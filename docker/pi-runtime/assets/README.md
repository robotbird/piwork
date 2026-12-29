# Build assets

Files the image needs but that are slow or impossible to fetch during a
build. Put a file here and the build uses it instead of downloading:

| File | Used for | Expected checksum (md5) |
| --- | --- | --- |
| `u2net.onnx` | the background-removal model of the `image-processing` system skill | `60024c5c889badc19c04ad937298a77b` |

Sources of `u2net.onnx` (176 MB):
<https://github.com/danielgatis/rembg/releases/download/v0.0.0/u2net.onnx>,
mirrored for example at
<https://huggingface.co/tomjackson2023/rembg/resolve/main/u2net.onnx>.

The directory is part of the build context; the files themselves are
git-ignored and never become image layers on their own.
