

// ============================================================================
// Worker 内 pako / zopfli 加载
// ============================================================================

/** pako CDN 列表（与 png-quantizer.js 一致，双 fallback） */
const PAKO_CDNS = [
	/* orig: https://cdn.jsdelivr.net/npm/pako@1/dist/pako.min.js -> jsDelivr resolved 1.0.11 */
	self.location.origin + '/static/vendor/pako-1.0.11-pako.min.js',
	/* orig: https://unpkg.com/pako@1/dist/pako.min.js -> unpkg resolved 1.0.11 */
	self.location.origin + '/static/vendor/pako-1.0.11-pako.min.js',
]

/** 本地 zopfli-lib.js / wasm 绝对 URL（由主线程通过 init 消息传入） */
let _zopfliLibUrl = ''
let _zopfliWasmUrl = ''

/** zopfli 模块加载状态 */
let _zopfliReady = false
let _zopfliLoading = null

/**
 * 在 Worker 内加载 pako（通过 importScripts）。
 * importScripts 是同步的，加载完成后 self.pako 即可用。
 */
function _loadPako() {
	if (self.pako) return
	for (const url of PAKO_CDNS) {
		try {
			importScripts(url)
			if (self.pako) return
		} catch (e) {
			// 当前 CDN 失败，尝试下一个
		}
	}
	throw new Error('All pako CDNs failed in Worker')
}

/**
 * 在 Worker 内加载 zopfli WASM（Emscripten Module）。
 *
 * zopfli-lib.js 在 Worker 环境走 ENVIRONMENT_IS_WORKER 分支：
 *   - scriptDirectory = self.location.href（去掉文件名部分）
 *   - locateFile("libzopfli-<hash8>.wasm") → scriptDirectory + "libzopfli-<hash8>.wasm"
 *   - 通过 fetch + WebAssembly.instantiate 异步加载
 *
 * 但 Worker 的 self.location.href 是 Blob URL（zopfli-worker.js 通过
 * Blob URL 创建），locateFile 无法据此定位 wasm 文件。
 * 因此我们在加载 zopfli-lib.js 前预设 Module.wasmBinary，
 * Emscripten 检测到 wasmBinary 后跳过自身 fetch，直接用预设二进制实例化。
 *
 * @returns {Promise<void>}
 */
async function _loadZopfliInWorker() {
	if (_zopfliReady) return
	if (_zopfliLoading) return _zopfliLoading

	_zopfliLoading = (async () => {
		try {
			// 1. fetch 本地 libzopfli-<hash8>.wasm（主线程已传入绝对 URL）
			//    Worker 的 self.location 是 Blob URL，相对路径会解析失败，
			//    因此必须用主线程拼好的绝对 URL
			const wasmUrl = _zopfliWasmUrl
			let wasmBuffer = null
			let lastErr = null
			for (let attempt = 0; attempt < 3; attempt++) {
				try {
					const resp = await fetch(wasmUrl)
					if (!resp.ok) throw new Error('HTTP ' + resp.status)
					wasmBuffer = await resp.arrayBuffer()
					break
				} catch (ex) {
					lastErr = ex
					if (attempt < 2) {
						await new Promise((r) => setTimeout(r, 500 * Math.pow(2, attempt)))
					}
				}
			}
			if (!wasmBuffer) {
				throw new Error('Failed to fetch libzopfli wasm in Worker: ' + (lastErr && lastErr.message))
			}

			// 2. 预设 Module.wasmBinary
			//    Emscripten 检测到 wasmBinary 后跳过自身 fetch
			self.Module = self.Module || {}
			self.Module.wasmBinary = wasmBuffer
			self.Module.noInitialRun = true

			// 3. 注册 onRuntimeInitialized 回调
			const runtimeReady = new Promise((resolve, reject) => {
				const timeoutId = setTimeout(() => {
					reject(new Error('zopfli WASM init timeout in Worker (10s)'))
				}, 10000)
				self.Module.onRuntimeInitialized = function () {
					clearTimeout(timeoutId)
					resolve()
				}
			})

			// 4. 通过 importScripts 加载 zopfli-lib.js
			//    Emscripten 会在 ENVIRONMENT_IS_WORKER 分支内执行
			importScripts(_zopfliLibUrl)

			// 5. 等待 WASM 实例化完成
			await runtimeReady

			// 6. 验证 C 导出
			const mod = self.Module
			if (typeof mod._compress !== 'function' ||
				typeof mod._createZopfliJsOutput !== 'function' ||
				typeof mod._malloc !== 'function' ||
				typeof mod._deallocate !== 'function') {
				throw new Error('zopfli C exports not found in Worker')
			}

			_zopfliReady = true
		} finally {
			// 失败时重置 _zopfliLoading，允许下次重试
			_zopfliLoading = null
		}
	})()

	return _zopfliLoading
}

/**
 * 在 Worker 内执行 zopfli 压缩（同步 WASM 调用）。
 *
 * @param {Uint8Array} buffer 原始未压缩数据
 * @param {number} format 0=GZIP, 1=ZLIB, 2=DEFLATE
 * @param {object} options { numiterations, blocksplitting, blocksplittingmax }
 * @returns {Uint8Array} 压缩后数据
 */
function _compressInWorker(buffer, format, options = {}) {
	const mod = self.Module

	const opts = Object.assign({
		verbose: false,
		verbose_more: false,
		numiterations: 15,
		blocksplitting: true,
		blocksplittingmax: 15,
	}, options)

	const input = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer)
	const bufferPtr = mod._malloc(input.length)
	mod.HEAPU8.set(input, bufferPtr)

	const output = mod._createZopfliJsOutput()

	try {
		mod._compress(
			bufferPtr, input.length, output, format,
			opts.verbose ? 1 : 0, opts.verbose_more ? 1 : 0,
			opts.numiterations,
			opts.blocksplitting ? 1 : 0, opts.blocksplittingmax
		)

		const outputPtr = mod._getBuffer(output)
		const outputSize = mod._getBufferSize(output)
		const result = mod.HEAPU8.slice(outputPtr, outputPtr + outputSize)

		return result
	} finally {
		// 确保释放 WASM 内存（无论成功或失败）
		try { mod._deallocate(mod._getBuffer(output)) } catch (_) {}
		try { mod._deallocate(output) } catch (_) {}
		try { mod._deallocate(bufferPtr) } catch (_) {}
	}
}

/**
 * 在 Worker 内执行 inflate + 重压缩。
 *
 * 与主线程版 _recompressZlib 逻辑一致，但所有调用都在 Worker 内同步执行。
 *
 * @param {ArrayBuffer} zlibBuffer zlib 封装的 deflate 流
 * @param {object} config { engine, deflateLevel?, iterations? }
 * @returns {ArrayBuffer|null} 压缩后的 zlib 流；null = 失败或更大
 */
function _recompressInWorker(zlibBuffer, config) {
	const zlibData = new Uint8Array(zlibBuffer)

	if (!self.pako) {
		throw new Error('pako not available in Worker')
	}

	// 阶段 1：解压 zlib 流 → 原始像素数据
	let rawData
	try {
		rawData = self.pako.inflate(zlibData)
	} catch (e) {
		throw new Error('pako.inflate failed: ' + e.message)
	}

	if (!rawData || rawData.length === 0) {
		throw new Error('inflate returned empty data')
	}

	// 阶段 2：根据引擎选择重压缩方式
	let result

	if (config.engine === 'pako') {
		try {
			result = self.pako.deflate(rawData, { level: config.deflateLevel })
		} catch (e) {
			throw new Error('pako.deflate failed: ' + e.message)
		}
	} else if (config.engine === 'zopfli') {
		if (!_zopfliReady || !self.Module) {
			throw new Error('zopfli module not ready in Worker')
		}
		result = _compressInWorker(rawData, 1 /* ZLIB */, {
			numiterations: config.iterations,
			blocksplitting: true,
			blocksplittingmax: 15,
		})
	} else {
		throw new Error('unknown engine: ' + config.engine)
	}

	if (!result || result.length === 0) {
		return null
	}

	// 压缩后更大 → 丢弃
	if (result.length >= zlibData.length) {
		return null
	}

	// 返回独立 ArrayBuffer（Transferable）
	// zopfli: result 来自 HEAPU8.slice()，已是独立 buffer
	// pako: result 可能是内部大缓冲区的视图，需 slice() 确保独立
	if (result.byteOffset !== 0 || result.byteLength !== result.buffer.byteLength) {
		return result.slice().buffer
	}
	return result.buffer
}

// ============================================================================
// 消息处理
// ============================================================================

self.onmessage = async function (e) {
	const msg = e.data
	if (!msg || !msg.type) return

	// init 消息：设置 zopfli-lib.js / wasm 绝对 URL
	if (msg.type === 'init') {
		_zopfliLibUrl = msg.zopfliLibUrl
		_zopfliWasmUrl = msg.zopfliWasmUrl
		self.postMessage({ type: 'init-done' })
		return
	}

	if (msg.type !== 'compress') return

	const { id, buffer, config } = msg

	try {
		// 确保 pako 可用
		if (!self.pako) {
			_loadPako()
		}

		// zopfli 引擎需要加载 WASM
		if (config.engine === 'zopfli' && !_zopfliReady) {
			await _loadZopfliInWorker()
		}

		const result = _recompressInWorker(buffer, config)

		self.postMessage({
			type: 'result',
			id,
			result: result, // ArrayBuffer 或 null
		}, result ? [result] : [])
	} catch (ex) {
		self.postMessage({
			type: 'result',
			id,
			result: null,
			error: ex && ex.message || String(ex),
		})
	}
}
