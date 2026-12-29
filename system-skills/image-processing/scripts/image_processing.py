#!/usr/bin/env python3
"""Local image processing toolkit for the piwork image-processing skill.

All operations run locally with Pillow / OpenCV / rembg — no cloud APIs.

Subcommands:
  info      Show image metadata (size, mode, format)
  convert   Convert format (png/jpg/jpeg/webp/bmp/tiff) with quality control
  resize    Resize / crop / rotate / flip
  erase     Remove watermarks, text or stamps by region (OpenCV inpainting)
  enhance   Denoise / sharpen / brightness / contrast / low-light / upscale
  beauty    Portrait skin smoothing (bilateral filter approximation)
  restore   Old-photo cleanup (auto-contrast + denoise + optional inpaint)
  matting   Background removal to transparent PNG (rembg / u2net)

Exit codes: 0 ok, 2 usage, 3 input/output error, 4 processing failure.
"""

import os
import sys


def _bootstrap_interpreter():
    """Re-exec with .pi/skill-venv python when available (skills live at
    .pi/skills/<name>/scripts/, the venv at .pi/skill-venv/)."""
    venv_python = os.path.abspath(
        os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "..", "skill-venv", "bin", "python")
    )
    if os.path.isfile(venv_python) and os.path.realpath(venv_python) != os.path.realpath(sys.executable):
        os.execv(venv_python, [venv_python, os.path.abspath(__file__)] + sys.argv[1:])


_bootstrap_interpreter()

import argparse  # noqa: E402
import json  # noqa: E402


def _die(code, message):
    print(f"error: {message}", file=sys.stderr)
    sys.exit(code)


def _require(modules_hint):
    _die(
        4,
        f"missing dependencies: {modules_hint}. "
        "Install with: pip install pillow opencv-python-headless numpy rembg onnxruntime "
        "(or run through the .pi/skill-venv interpreter).",
    )


try:
    from PIL import Image, ImageEnhance, ImageFilter, ImageOps
except ImportError:
    _require("pillow")

try:
    import cv2
    import numpy as np
except ImportError:
    _require("opencv-python-headless, numpy")


def _open_image(path):
    try:
        image = Image.open(path)
        image.load()
        return image
    except Exception as error:  # noqa: BLE001
        _die(3, f"cannot open image {path}: {error}")


def _pil_to_cv(image):
    rgb = image.convert("RGB")
    return cv2.cvtColor(np.array(rgb), cv2.COLOR_RGB2BGR)


def _cv_to_pil(matrix):
    return Image.fromarray(cv2.cvtColor(matrix, cv2.COLOR_BGR2RGB))


def _save(image, path, quality=None):
    try:
        save_params = {}
        if quality is not None and path.lower().endswith((".jpg", ".jpeg")):
            save_params["quality"] = quality
        os.makedirs(os.path.dirname(os.path.abspath(path)) or ".", exist_ok=True)
        image.save(path, **save_params)
        print(json.dumps({"ok": True, "output": os.path.abspath(path), "size": image.size, "mode": image.mode}))
    except Exception as error:  # noqa: BLE001
        _die(3, f"cannot save {path}: {error}")


def _parse_region(value):
    parts = [part.strip() for part in value.split(",")]
    if len(parts) != 4:
        _die(2, f"invalid region '{value}' (expected x,y,width,height)")
    try:
        x, y, w, h = (int(part) for part in parts)
    except ValueError:
        _die(2, f"invalid region '{value}' (expected integer x,y,width,height)")
    if w <= 0 or h <= 0:
        _die(2, f"invalid region '{value}' (width/height must be positive)")
    return x, y, w, h


def cmd_info(args):
    image = _open_image(args.image)
    print(
        json.dumps(
            {
                "format": image.format,
                "mode": image.mode,
                "size": list(image.size),
                "megapixels": round(image.size[0] * image.size[1] / 1e6, 2),
            },
            ensure_ascii=False,
        )
    )


def cmd_convert(args):
    image = _open_image(args.image)
    if image.mode in ("P", "RGBA") and args.output.lower().endswith((".jpg", ".jpeg")):
        background = Image.new("RGB", image.size, tuple(int(c) for c in _hex_to_rgb(args.background)))
        if image.mode == "P":
            image = image.convert("RGBA")
        background.paste(image, mask=image.split()[-1])
        image = background
    _save(image, args.output, args.quality)


def _hex_to_rgb(value):
    value = value.lstrip("#")
    if len(value) == 3:
        value = "".join(ch * 2 for ch in value)
    try:
        return tuple(int(value[i : i + 2], 16) for i in (0, 2, 4))
    except Exception:  # noqa: BLE001
        _die(2, f"invalid color '{value}' (expected hex like #ffffff)")


def cmd_resize(args):
    image = _open_image(args.image)
    if args.crop:
        x, y, w, h = _parse_region(args.crop)
        width, height = image.size
        x, y = max(0, min(x, width)), max(0, min(y, height))
        w, h = min(w, width - x), min(h, height - y)
        image = image.crop((x, y, x + w, y + h))
    if args.rotate:
        image = image.rotate(args.rotate, expand=True, fillcolor=(255, 255, 255) if image.mode == "RGB" else None)
    if args.flip in ("horizontal", "both"):
        image = image.transpose(Image.FLIP_LEFT_RIGHT)
    if args.flip in ("vertical", "both"):
        image = image.transpose(Image.FLIP_TOP_BOTTOM)
    if args.scale and args.scale != 1.0:
        image = image.resize(
            (max(1, round(image.size[0] * args.scale)), max(1, round(image.size[1] * args.scale))),
            Image.LANCZOS,
        )
    if args.size:
        try:
            target_w, target_h = (int(part) for part in args.size.split("x"))
        except ValueError:
            _die(2, f"invalid size '{args.size}' (expected WxH)")
        image = image.resize((target_w, target_h), Image.LANCZOS)
    _save(image, args.output, args.quality)


def _build_mask(shape, regions, dilate, auto_text=False, reference=None):
    mask = np.zeros(shape[:2], dtype=np.uint8)
    for value in regions or []:
        x, y, w, h = _parse_region(value)
        y = max(0, y)
        x = max(0, x)
        h, w = min(h, shape[0] - y), min(w, shape[1] - x)
        if h <= 0 or w <= 0:
            continue
        mask[y : y + h, x : x + w] = 255
    if auto_text and regions:
        # Inside each region keep only pixels that differ from the region's
        # median color — approximates watermark/text strokes while protecting
        # photo texture. Falls back to the whole region when flat.
        for value in regions:
            x, y, w, h = _parse_region(value)
            y, x = max(0, y), max(0, x)
            h, w = min(h, shape[0] - y), min(w, shape[1] - x)
            if h <= 0 or w <= 0:
                continue
            patch = reference[y : y + h, x : x + w]
            if patch is None or patch.size == 0:
                continue
            median = np.median(patch.reshape(-1, patch.shape[-1]), axis=0)
            distance = np.abs(patch.astype(np.int16) - median.astype(np.int16)).sum(axis=2)
            strokes = (distance > int(np.percentile(distance, 60))).astype(np.uint8) * 255
            blended = np.maximum(mask[y : y + h, x : x + w], strokes)
            mask[y : y + h, x : x + w] = blended
    if dilate > 0:
        kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (dilate, dilate))
        mask = cv2.dilate(mask, kernel)
    return mask


def cmd_erase(args):
    image = _open_image(args.image)
    matrix = _pil_to_cv(image)
    regions = args.region or []
    if not regions and not args.auto:
        _die(2, "erase needs at least one --region x,y,w,h (repeatable)")
    mask = _build_mask(matrix.shape, regions, args.dilate, auto_text=True, reference=matrix)
    if not mask.any():
        _die(4, "erase produced an empty mask; check the region coordinates")
    method = cv2.INPAINT_TELEA if args.method == "telea" else cv2.INPAINT_NS
    result = cv2.inpaint(matrix, mask, args.radius, method)
    _save(_cv_to_pil(result), args.output)


def cmd_enhance(args):
    image = _open_image(args.image)
    if args.denoise:
        matrix = _pil_to_cv(image)
        matrix = cv2.fastNlMeansDenoisingColored(matrix, None, args.denoise, args.denoise, 7, 21)
        image = _cv_to_pil(matrix)
    if args.brightness != 1.0:
        image = ImageEnhance.Brightness(image).enhance(args.brightness)
    if args.contrast != 1.0:
        image = ImageEnhance.Contrast(image).enhance(args.contrast)
    if args.color != 1.0:
        image = ImageEnhance.Color(image).enhance(args.color)
    if args.sharpness != 1.0:
        image = ImageEnhance.Sharpness(image).enhance(args.sharpness)
    if args.low_light:
        matrix = _pil_to_cv(image)
        lab = cv2.cvtColor(matrix, cv2.COLOR_BGR2LAB)
        lightness = lab[:, :, 0]
        lightness = cv2.createCLAHE(clipLimit=3.0, tileGridSize=(8, 8)).apply(lightness)
        lab[:, :, 0] = lightness
        image = _cv_to_pil(cv2.cvtColor(lab, cv2.COLOR_LAB2BGR))
        image = ImageEnhance.Brightness(image).enhance(1.08)
    if args.upscale and args.upscale > 1.0:
        image = image.resize(
            (max(1, round(image.size[0] * args.upscale)), max(1, round(image.size[1] * args.upscale))),
            Image.LANCZOS,
        )
        image = image.filter(ImageFilter.UnsharpMask(radius=2, percent=80, threshold=3))
    _save(image, args.output, args.quality)


def cmd_beauty(args):
    image = _open_image(args.image)
    matrix = _pil_to_cv(image)
    smoothed = cv2.bilateralFilter(matrix, args.diameter, args.sigma_color, args.sigma_space)
    # Preserve edges: blend smoothed result with the original using the
    # smoothed image's own edge map so contours stay crisp.
    edges = cv2.adaptiveThreshold(
        cv2.cvtColor(smoothed, cv2.COLOR_BGR2GRAY), 255, cv2.ADAPTIVE_THRESH_MEAN_C, cv2.THRESH_BINARY, 9, 3
    )
    edges = cv2.cvtColor(edges, cv2.COLOR_GRAY2BGR)
    blended = np.where(edges == 255, matrix, smoothed)
    result = Image.fromarray(cv2.cvtColor(blended, cv2.COLOR_BGR2RGB))
    if args.whiten:
        result = ImageEnhance.Brightness(result).enhance(1.0 + args.whiten)
        result = ImageEnhance.Color(result).enhance(1.0 + args.whiten * 0.3)
    if args.smooth > 0:
        result = result.filter(ImageFilter.SMOOTH_MORE) if args.smooth >= 2 else result
    _save(result, args.output, args.quality)


def cmd_restore(args):
    image = _open_image(args.image)
    matrix = _pil_to_cv(image)
    matrix = cv2.fastNlMeansDenoisingColored(matrix, None, 6, 6, 7, 21)
    image = _cv_to_pil(matrix)
    if args.region:
        regions = args.region
        mask = _build_mask(matrix.shape, regions, args.dilate, auto_text=True, reference=matrix)
        if mask.any():
            matrix = cv2.inpaint(matrix, mask, 3, cv2.INPAINT_TELEA)
            image = _cv_to_pil(matrix)
    image = ImageOps.autocontrast(image, cutoff=args.autocontrast)
    _save(image, args.output, args.quality)


def cmd_matting(args):
    try:
        from rembg import new_session, remove
    except ImportError:
        _require("rembg, onnxruntime")

    image = _open_image(args.image)
    session = new_session(args.model)
    result = remove(image, session=session, alpha_matting=args.alpha_matting)
    if args.background:
        rgb = tuple(int(c) for c in _hex_to_rgb(args.background))
        background = Image.new("RGBA", result.size, rgb + (255,))
        background.paste(result, mask=result.split()[-1])
        result = background.convert("RGB")
    if args.fit_crop:
        alpha = result.split()[-1]
        bbox = alpha.getbbox()
        if bbox:
            result = result.crop(bbox)
    _save(result, args.output)


def build_parser():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    subparsers = parser.add_subparsers(dest="command", required=True)

    def add_common(sub, image=True, output=True, quality=True):
        if image:
            sub.add_argument("--image", required=True, help="input image path")
        if output:
            sub.add_argument("--output", required=True, help="output image path")
        if quality:
            sub.add_argument("--quality", type=int, default=92, help="JPEG quality (1-100, default 92)")

    sub = subparsers.add_parser("info", help="show image metadata")
    sub.add_argument("--image", required=True)
    sub.set_defaults(func=cmd_info)

    sub = subparsers.add_parser("convert", help="convert image format")
    add_common(sub)
    sub.add_argument("--background", default="#ffffff", help="background hex color when flattening transparency to JPG")
    sub.set_defaults(func=cmd_convert)

    sub = subparsers.add_parser("resize", help="resize / crop / rotate / flip")
    add_common(sub)
    sub.add_argument("--size", help="target size WxH")
    sub.add_argument("--scale", type=float, help="scale factor, e.g. 0.5 or 2.0")
    sub.add_argument("--crop", help="crop region x,y,width,height")
    sub.add_argument("--rotate", type=float, help="rotation degrees (clockwise-negative, expands canvas)")
    sub.add_argument("--flip", choices=["horizontal", "vertical", "both"])
    sub.set_defaults(func=cmd_resize)

    sub = subparsers.add_parser("erase", help="remove watermark / text / stamps by region inpainting")
    add_common(sub)
    sub.add_argument("--region", action="append", help="region x,y,width,height (repeatable)")
    sub.add_argument("--auto", action="store_true", help="allow region auto stroke detection (default behavior)")
    sub.add_argument("--dilate", type=int, default=5, help="mask dilation pixels (default 5)")
    sub.add_argument("--radius", type=int, default=3, help="inpaint radius (default 3)")
    sub.add_argument("--method", choices=["telea", "ns"], default="telea")
    sub.set_defaults(func=cmd_erase)

    sub = subparsers.add_parser("enhance", help="denoise / sharpen / tone / low-light / upscale")
    add_common(sub)
    sub.add_argument("--denoise", type=int, help="denoise strength h (e.g. 5-15)")
    sub.add_argument("--brightness", type=float, default=1.0)
    sub.add_argument("--contrast", type=float, default=1.0)
    sub.add_argument("--color", type=float, default=1.0)
    sub.add_argument("--sharpness", type=float, default=1.0)
    sub.add_argument("--low-light", action="store_true", help="CLAHE-based low-light lift")
    sub.add_argument("--upscale", type=float, help="upscale factor with unsharp mask (e.g. 2.0)")
    sub.set_defaults(func=cmd_enhance)

    sub = subparsers.add_parser("beauty", help="portrait skin smoothing")
    add_common(sub)
    sub.add_argument("--diameter", type=int, default=9, help="bilateral filter diameter (default 9)")
    sub.add_argument("--sigma-color", type=float, default=75.0)
    sub.add_argument("--sigma-space", type=float, default=75.0)
    sub.add_argument("--whiten", type=float, default=0.0, help="whitening strength 0.0-0.3")
    sub.add_argument("--smooth", type=int, default=1, choices=[0, 1, 2], help="extra smoothing pass")
    sub.set_defaults(func=cmd_beauty)

    sub = subparsers.add_parser("restore", help="old-photo cleanup")
    add_common(sub)
    sub.add_argument("--region", action="append", help="scratch/damage region x,y,width,height (repeatable)")
    sub.add_argument("--dilate", type=int, default=5)
    sub.add_argument("--autocontrast", type=int, default=1, help="autocontrast cutoff percent (default 1)")
    sub.set_defaults(func=cmd_restore)

    sub = subparsers.add_parser("matting", help="remove background (rembg)")
    add_common(sub, quality=False)
    sub.add_argument("--model", default="u2net", help="rembg model: u2net | u2netp | isnet-general-use | silueta")
    sub.add_argument("--background", help="composite onto a hex color instead of transparency")
    sub.add_argument("--alpha-matting", action="store_true", help="higher-quality alpha matting (slower)")
    sub.add_argument("--fit-crop", action="store_true", help="crop output to the subject bounding box")
    sub.set_defaults(func=cmd_matting)

    return parser


def main():
    parser = build_parser()
    args = parser.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
