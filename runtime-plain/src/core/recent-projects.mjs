// The retired workspace cached a different .fpproj schema without a shared reader.
const databaseName = "framepacker-next-workbench";
const metadataStore = "recent-projects";
const snapshotStore = "project-snapshots";
const maxProjects = 20;

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(databaseName, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(metadataStore, { keyPath: "id" });
      request.result.createObjectStore(snapshotStore);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function withStores(names, mode, operation) {
  const db = await openDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(names, mode);
      transaction.onabort = () => reject(transaction.error ?? new Error("最近工程存储操作已撤销。"));
      let request;
      transaction.oncomplete = () => resolve(request?.result);
      try {
        request = operation(...names.map((name) => transaction.objectStore(name)));
      } catch (error) {
        transaction.abort();
        reject(error);
      }
    });
  } finally {
    db.close();
  }
}

function newestFirst(a, b) {
  return b.updatedAt - a.updatedAt || a.id.localeCompare(b.id);
}

/** Update the listed project and its restorable ZIP in a single committed transaction. */
export async function rememberRecentProject(project, snapshot, frameCount) {
  await withStores([metadataStore, snapshotStore], "readwrite", (recent, snapshots) => {
    recent.put({ ...project, frameCount, updatedAt: Date.now() });
    snapshots.put(snapshot, project.id);
    const request = recent.getAll();
    request.onsuccess = () => {
      for (const { id } of request.result.sort(newestFirst).slice(maxProjects)) {
        recent.delete(id);
        snapshots.delete(id);
      }
    };
    return request;
  });
}

/** List names and timestamps without loading the corresponding ZIP payloads. */
export async function listRecentProjects() {
  const entries = await withStores([metadataStore], "readonly", (recent) => recent.getAll());
  return entries.sort(newestFirst);
}

export function readRecentProject(id) {
  return withStores([snapshotStore], "readonly", (snapshots) => snapshots.get(id));
}

export function removeRecentProject(id) {
  return withStores([metadataStore, snapshotStore], "readwrite", (recent, snapshots) => {
    recent.delete(id);
    snapshots.delete(id);
  });
}
