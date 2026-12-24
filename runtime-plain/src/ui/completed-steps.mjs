/**
 * Let the entire completed header toggle its own content, except its independent actions.
 * Keep one keyboard target: wrapping the header in a button would nest the save/import buttons.
 */
export function bindStepDisclosure(card, label, expanded, change) {
  const header = card.querySelector(":scope > .step-header");
  const toggle = header.querySelector(".step-toggle");
  toggle.tabIndex = 0;
  toggle.setAttribute("role", "button");
  toggle.setAttribute("aria-label", label);

  function display(open) {
    toggle.setAttribute("aria-expanded", String(open));
    toggle.classList.toggle("fp-icon-triangle-down", open);
    toggle.classList.toggle("fp-icon-triangle-right", !open);
  }
  display(expanded);
  header.addEventListener("click", (event) => {
    if (event.target.closest(".step-header-actions, .step2-header-actions")) return;
    const open = toggle.getAttribute("aria-expanded") !== "true";
    if (change(open) !== false) display(open);
  });
  toggle.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    if (!event.repeat) toggle.click();
  });
}
