"use strict";

const preview = document.querySelector("#preview");
const viewControl = document.querySelector("#view-control");
const discSurface = document.querySelector("#disc-surface");
const discFallback = document.querySelector("#disc-fallback");
const renderStatus = document.querySelector("#render-status");
const resetAngle = document.querySelector("#reset-angle");
const fileInput = document.querySelector("#file-input");
const uploadButton = document.querySelector("#upload-button");
const uploadFeedback = document.querySelector("#upload-feedback");
const sourceThumb = document.querySelector("#source-thumb");
const sourceName = document.querySelector("#source-name");
const restoreSample = document.querySelector("#restore-sample");
const modeSetting = document.querySelector("#mode-setting");
const colorNote = document.querySelector("#color-note");
const supportedTypes = new Set(["image/png", "image/jpeg", "image/webp"]);
const settings = { media: "bd", mode: "color", engraving: 1, spectrum: .82, scale: 1, angleX: 7, angleY: -9 };
const sampleImage = new Image();
sampleImage.src = SAMPLE_COVER;
const sampleReady = sampleImage.decode();

let renderer = null;
let coverRequest = 0;
let coverUrl = null;
let coverImage = null;

function renderDisc() {
  renderer?.draw(settings);
}

function showCover(image, name, isSample) {
  renderer?.setCover(image);
  coverImage = image;
  sourceThumb.src = image.src;
  sourceName.textContent = name;
  sourceName.title = name;
  restoreSample.hidden = isSample;
  renderDisc();
}

function showRenderStatus(message) {
  const failed = Boolean(message);
  renderStatus.textContent = message;
  renderStatus.hidden = !failed;
  discSurface.hidden = failed;
  discFallback.hidden = !failed;
  resetAngle.disabled = failed;
  viewControl.tabIndex = failed ? -1 : 0;
}

function initializeRenderer() {
  try {
    renderer = DiscOptics.create(discSurface);
    if (coverImage) renderer.setCover(coverImage);
    showRenderStatus("");
    renderDisc();
  } catch (error) {
    renderer = null;
    showRenderStatus("当前显示静态示例。启用浏览器的 WebGL 或硬件加速后可实时预览。");
    console.warn(error.message);
  }
}

function resizePreview() {
  const perspective = viewControl.clientWidth * DiscOptics.viewDistanceMm / DiscOptics.diameterMm;
  viewControl.style.setProperty("--disc-perspective", `${perspective}px`);
  renderDisc();
}

document.querySelector("#view-distance").textContent = DiscOptics.viewDistanceMm / 10;
initializeRenderer();
resizePreview();
new ResizeObserver(resizePreview).observe(viewControl);
window.addEventListener("resize", resizePreview);
discSurface.addEventListener("webglcontextlost", (event) => {
  event.preventDefault();
  renderer = null;
  showRenderStatus("正在恢复盘面渲染，暂显示静态示例。");
});
discSurface.addEventListener("webglcontextrestored", initializeRenderer);

function reportUpload(message, state = "") {
  uploadFeedback.dataset.state = state;
  uploadFeedback.textContent = message;
}

sampleReady.then(() => {
  if (!coverImage) showCover(sampleImage, "山脊示例", true);
}).catch(() => {
  if (!coverRequest) reportUpload("示例封面读取失败，请选择自己的图片。", "error");
});

async function importCover(file) {
  const request = ++coverRequest;
  const hasSupportedExtension = /\.(?:png|jpe?g|webp)$/i.test(file.name);
  const hasUnknownType = !file.type || file.type === "application/octet-stream";

  if (!supportedTypes.has(file.type) && !(hasUnknownType && hasSupportedExtension)) {
    reportUpload("请选择 PNG、JPG 或 WebP 图片。", "error");
    return;
  }

  reportUpload("正在读取封面…", "loading");
  const candidateUrl = URL.createObjectURL(file);

  try {
    const image = new Image();
    image.src = candidateUrl;
    await image.decode();

    if (request !== coverRequest) return;

    const previousUrl = coverUrl;
    showCover(image, file.name, false);
    coverUrl = candidateUrl;
    if (previousUrl) URL.revokeObjectURL(previousUrl);
    reportUpload("");
  } catch {
    if (request === coverRequest) {
      reportUpload("无法读取这张图片。请重新选择，或换一张图片。", "error");
    }
  } finally {
    if (candidateUrl !== coverUrl) URL.revokeObjectURL(candidateUrl);
  }
}

uploadButton.addEventListener("click", () => fileInput.click());

fileInput.addEventListener("change", () => {
  const file = fileInput.files[0];
  fileInput.value = "";
  if (file) void importCover(file);
});

restoreSample.addEventListener("click", async () => {
  const request = ++coverRequest;
  uploadButton.focus();
  try {
    await sampleReady;
    if (request !== coverRequest) return;

    showCover(sampleImage, "山脊示例", true);
    if (coverUrl) URL.revokeObjectURL(coverUrl);
    coverUrl = null;
    reportUpload("");
  } catch {
    if (request === coverRequest) reportUpload("无法恢复示例封面。", "error");
  }
});

function isFileDrag(event) {
  return event.dataTransfer.types.includes("Files");
}

uploadButton.addEventListener("dragover", (event) => {
  if (!isFileDrag(event)) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = "copy";
  uploadButton.dataset.dragging = "";
});

uploadButton.addEventListener("dragleave", () => {
  delete uploadButton.dataset.dragging;
});

uploadButton.addEventListener("drop", (event) => {
  if (!isFileDrag(event)) return;
  event.preventDefault();
  delete uploadButton.dataset.dragging;

  if (event.dataTransfer.files.length !== 1) {
    ++coverRequest;
    reportUpload("请每次拖入一张封面图片。", "error");
    return;
  }

  void importCover(event.dataTransfer.files[0]);
});

// Keep accidental file drops outside the upload area from navigating away.
for (const type of ["dragover", "drop"]) {
  window.addEventListener(type, (event) => {
    if (isFileDrag(event)) event.preventDefault();
  });
}

function updateMediaAndMode() {
  settings.media = document.querySelector('input[name="media"]:checked').value;
  settings.mode = document.querySelector('input[name="mode"]:checked').value;
  preview.dataset.media = settings.media;
  modeSetting.hidden = settings.media === "cd";
  colorNote.hidden = modeSetting.hidden || settings.mode !== "color";
  renderDisc();
}

for (const input of document.querySelectorAll('input[type="radio"]')) {
  input.addEventListener("change", updateMediaAndMode);
}
updateMediaAndMode();

for (const input of document.querySelectorAll('input[type="range"]')) {
  const output = input.nextElementSibling;
  const setting = input.id === "cover-scale" ? "scale" : input.id;
  const updateSlider = () => {
    const value = input.valueAsNumber;
    const progress = (value - Number(input.min)) / (Number(input.max) - Number(input.min));
    input.style.setProperty("--progress", `${progress * 100}%`);
    input.setAttribute("aria-valuetext", `${value}%`);
    output.value = `${value}%`;
    settings[setting] = value / 100;
    renderDisc();
  };
  updateSlider();
  input.addEventListener("input", updateSlider);
}

const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");
const tilt = { x: 0, y: 0, targetX: 0, targetY: 0, frame: 0, lastTime: 0 };

function paintAngle() {
  const { x, y } = tilt;
  settings.angleX = 7 - y * 25;
  settings.angleY = -9 + x * 29;
  preview.style.setProperty("--tilt-x", `${settings.angleX}deg`);
  preview.style.setProperty("--tilt-y", `${settings.angleY}deg`);
  renderDisc();
}

function animateAngle(time) {
  const deltaX = tilt.targetX - tilt.x;
  const deltaY = tilt.targetY - tilt.y;

  if (Math.max(Math.abs(deltaX), Math.abs(deltaY)) < .003) {
    tilt.x = tilt.targetX;
    tilt.y = tilt.targetY;
    tilt.frame = 0;
    tilt.lastTime = 0;
  } else {
    const elapsed = tilt.lastTime ? time - tilt.lastTime : 16.7;
    const weight = 1 - Math.exp(-elapsed / 50);
    tilt.x += deltaX * weight;
    tilt.y += deltaY * weight;
    tilt.lastTime = time;
    tilt.frame = requestAnimationFrame(animateAngle);
  }
  paintAngle();
}

function aim(x, y) {
  tilt.targetX = Math.max(-1, Math.min(1, x));
  tilt.targetY = Math.max(-1, Math.min(1, y));

  if (reduceMotion.matches) {
    cancelAnimationFrame(tilt.frame);
    tilt.x = tilt.targetX;
    tilt.y = tilt.targetY;
    tilt.frame = 0;
    tilt.lastTime = 0;
    paintAngle();
  } else if (!tilt.frame) {
    tilt.frame = requestAnimationFrame(animateAngle);
  }
}

reduceMotion.addEventListener("change", () => aim(tilt.targetX, tilt.targetY));

preview.addEventListener("pointermove", (event) => {
  if (!renderer || event.pointerType === "touch" || event.target.closest("button")) return;

  const area = preview.getBoundingClientRect();
  aim(2 * (event.clientX - area.left) / area.width - 1,
      2 * (event.clientY - area.top) / area.height - 1);
});

preview.addEventListener("pointerleave", (event) => {
  if (event.pointerType !== "touch") aim(0, 0);
});

const directions = {
  ArrowLeft: [-.22, 0],
  ArrowRight: [.22, 0],
  ArrowUp: [0, -.22],
  ArrowDown: [0, .22],
};

viewControl.addEventListener("keydown", (event) => {
  if (event.key === "Home") {
    event.preventDefault();
    aim(0, 0);
  } else if (Object.hasOwn(directions, event.key)) {
    event.preventDefault();
    const [dx, dy] = directions[event.key];
    aim(tilt.targetX + dx, tilt.targetY + dy);
  }
});

resetAngle.addEventListener("click", () => aim(0, 0));
