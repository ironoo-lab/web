(() => {
  "use strict";
  document.getElementById("quickStudio")?.addEventListener("click", () => {
    document.querySelector('[data-page-tab="studio"]')?.click();
  });
  document.getElementById("quickFrame")?.addEventListener("click", () => {
    document.dispatchEvent(new Event("ironoo:open-frame"));
  });
  const profiles = {
    natural: { contrast: 100, sharpness: 20, mode: "pixel" },
    vivid: { contrast: 125, sharpness: 25, mode: "pixel" },
    detail: { contrast: 110, sharpness: 65, mode: "pixel" }
  };
  const buttons = [...document.querySelectorAll("[data-quality]")];
  function select(button) {
    buttons.forEach(b => b.setAttribute("aria-pressed", String(b === button)));
  }
  buttons.forEach(button => button.addEventListener("click", () => {
    const profile = profiles[button.dataset.quality];
    if (!profile) return;
    document.getElementById("uploadContrast").value = profile.contrast;
    document.getElementById("uploadSharpness").value = profile.sharpness;
    document.querySelector('[data-upload-mode="' + profile.mode + '"]')?.click();
    select(button);
  }));
  ["uploadContrast", "uploadSharpness"].forEach(id => {
    document.getElementById(id).addEventListener("input", () => select(null));
  });
  document.getElementById("mediaInput").addEventListener("change", () => select(buttons[0]));
})();
