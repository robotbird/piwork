---
name: image-processing
description: >-
  Process existing images with local scripts: remove watermarks, text or objects, enhance (denoise, sharpen, low-light, upscale), smooth portraits, restore old photos, remove or replace backgrounds, and convert, resize or crop. Use whenever the user provides an image and wants it cleaned up or adjusted rather than newly generated.
  本地图片处理：去水印 / 去文字、增强（降噪、锐化、提亮、放大）、人像美化、老照片修复、抠图换底，以及格式转换、缩放、裁剪。只要用户给了图片要处理、修复或调整就用本 skill；要从零生成图片请走 image-generation。
version: 1.2.0
license: Apache-2.0
compatibility: Requires Python 3.9+ with pillow, opencv-python-headless and numpy; rembg and onnxruntime for background removal
---

# Image Processing (local)

Use the script under this skill directory only when the user provides an existing image and requests one of the supported processing operations. Everything runs locally.

```bash
python3 <SKILL_DIR>/scripts/image_processing.py <command> [options]
```

`<SKILL_DIR>` is the directory containing this SKILL.md. The script auto-switches to the bundled Python environment (`.pi/skill-venv`) when present; otherwise it needs `pillow`, `opencv-python-headless`, `numpy` (and `rembg` + `onnxruntime` for matting) installed for the current `python3`.

## Routing Rules

- Watermark / text / logo / subtitle / stamp removal → `erase` (needs one or more `--region`).
- Sharpening, denoising, deblurring, low-light enhancement, upscaling → `enhance`.
- Portrait beautification / skin smoothing / retouching → `beauty`.
- Old-photo or damaged-image cleanup → `restore` (add `--region` for scratches/damage).
- Foreground extraction / transparent background / background removal → `matting`.
- `matting` alone only outputs the foreground on a transparent background. A white, colored, or replacement background needs `--background #rrggbb`; never claim matting alone completed a background swap.
- Generative requests (text-to-image, generative edits, style transfer) → see "生成类请求" below: hand them to the `image-generation` skill, which calls the `image_gen` tool; check first whether a local operation actually satisfies the need.

## 生成类请求

去水印 → `erase`、划痕修复 → `restore`、换纯色底 → `matting --background`、放大 → `enhance --upscale`：这些是**处理**需求，用本地管线完成并说明所用操作，不要走生成。

真正的生成需求（文生图、生成式修改、风格迁移、AI 扩图 / 上色、重绘缺失区域）不由本 skill 完成：加载 `image-generation`（品牌资产加载 `brand-design`）并按其流程调用 `image_gen`。`restore` / `enhance` 是经典算法，不得冒充生成效果。会话没有 `image_gen` 工具时，如实说明图像生成未配置；禁止调用任何外部生成 API、禁止假装生成。

生成后的衔接：工作区里的 `generated/*.png` 可直接用本 skill 的 `erase` / `matting` / `resize` 做后处理，或用 `deliver_file` 交付。

## Capability Notes (be honest with the user)

| Operation | Method | Quality expectation |
|---|---|---|
| `erase` | Region inpainting (OpenCV Telea/NS) | Best on watermarks/subtitles on smooth or low-texture areas; complex textures behind large regions may smear — show the result and offer region/method adjustments |
| `enhance` | Denoise + tone curves + CLAHE + LANCZOS upscale + unsharp | Genuine improvement on noise/exposure/sharpness; not a generative super-resolution — 2x–4x upscale only |
| `beauty` | Bilateral-filter skin smoothing + edge preservation + brightness | Approximate beautification (smoothing/whitening); no face detection, no face reshaping/slimming — say so when asked |
| `restore` | Denoise + autocontrast + region inpainting for scratches | Cleanup and scratch repair; no AI colorization and no generative reconstruction of missing regions |
| `matting` | rembg (u2net) neural matting | Good for people/products with clear contours; hair-level precision improves with `--alpha-matting` |

Never claim AI-generation-quality results for the classical operations. When a request exceeds the table above (e.g. "make the person smile", "reconstruct the torn half"), state the limitation instead of producing a poor approximation silently.

## Input Rules

- The input must be a local file path (`--image`). Do not convert images to Base64 in the conversation.
- Prefer writing outputs into the chat workspace or a fresh temp directory; never overwrite the user's original file — write to a new `--output` path and report it.
- Run `info` first when the size/mode is unknown; region coordinates (`x,y,width,height`) refer to the top-left origin in pixels.

## Examples

```bash
# 1. Remove a watermark in the lower-right corner (first check dimensions with info)
python3 <SKILL_DIR>/scripts/image_processing.py info --image "/abs/photo.png"
python3 <SKILL_DIR>/scripts/image_processing.py erase --image "/abs/photo.png" \
  --output "/abs/photo-clean.png" --region 870,940,300,60

# 2. Denoise + sharpen + brighten a dark photo
python3 <SKILL_DIR>/scripts/image_processing.py enhance --image "/abs/night.jpg" \
  --output "/abs/night-fixed.jpg" --denoise 8 --low-light --contrast 1.1

# 3. 2x upscale an old screenshot
python3 <SKILL_DIR>/scripts/image_processing.py enhance --image "/abs/shot.png" \
  --output "/abs/shot-2x.png" --upscale 2.0 --sharpness 1.3

# 4. Portrait smoothing
python3 <SKILL_DIR>/scripts/image_processing.py beauty --image "/abs/portrait.jpg" \
  --output "/abs/portrait-soft.jpg" --whiten 0.1

# 5. Old photo cleanup with scratch repair
python3 <SKILL_DIR>/scripts/image_processing.py restore --image "/abs/old.jpg" \
  --output "/abs/old-fixed.jpg" --region 120,80,200,12

# 6. Cut out a product onto transparency / onto white
python3 <SKILL_DIR>/scripts/image_processing.py matting --image "/abs/item.jpg" \
  --output "/abs/item.png"
python3 <SKILL_DIR>/scripts/image_processing.py matting --image "/abs/item.jpg" \
  --output "/abs/item-white.jpg" --background "#ffffff" --fit-crop

# 7. Format conversion / resize / crop / rotate
python3 <SKILL_DIR>/scripts/image_processing.py convert --image "/abs/a.png" --output "/abs/a.jpg" --quality 90
python3 <SKILL_DIR>/scripts/image_processing.py resize --image "/abs/a.jpg" --output "/abs/a-thumb.jpg" --scale 0.5
```

## Execution Flow

1. `info` the input when in doubt about dimensions; pick regions from real coordinates (users often describe positions like "lower-right" — convert to a region, and verify visually after the run when a viewer is available).
2. Run the operation once with a new `--output` path.
3. Check the exit code and the printed JSON result (`{"ok": true, "output": ...}`).
4. Report the absolute output path to the user; deliver final files through `deliver_file` when the session provides it.
5. If the quality is poor, adjust parameters (region/dilate/method, denoise strength, model) and re-run — this is local and cheap to iterate.

Exit codes: `0` success, `2` usage error (bad arguments/regions), `3` input/output error, `4` missing dependencies or empty mask. On failure, report the actual error message; never fabricate an output path.

## Dependencies

- Python 3.9+; `pillow`, `opencv-python-headless`, `numpy` for all commands, `rembg` and `onnxruntime` for `matting` — listed in `requirements.txt` and preinstalled in the sandbox image
- `matting` loads the u2net model (~176 MB). The sandbox image ships it; on a fresh machine the first run downloads it once into the user's rembg model directory — wait instead of retrying
