# syntax=docker/dockerfile:1
# pi-runtime: the sandbox runtime image of piwork's SandboxRpcBackend
# (lib/runtime/sandbox, lib/runtime/backends/sandbox-rpc).
#
# Build from the repository root, because the image installs the dependencies
# that the system skills declare in system-skills/*/requirements.txt:
#
#   docker build -f docker/pi-runtime/Dockerfile -t pi-runtime:dev .
#
# Dockerfile.dockerignore next to this file keeps that context to the skill
# declarations; it relies on BuildKit, the default of current Docker versions.
#
# Contents:
#   - the full Pi package: a lone dist/bundle is not a distributable install
#     (the bundle still resolves jiti and friends from the surrounding
#     node_modules; extension loading fails without them);
#   - one Python virtual environment with every dependency declared by the
#     system skills, plus the system packages their `compatibility` names
#     (LibreOffice, CJK fonts);
#   - typst, for typeset PDF output.
#
# Debian (glibc) rather than Alpine: PyMuPDF, OpenCV and ONNX Runtime publish
# no musl wheels, so the PDF and image skills could not be installed there.
#
# Runs as the non-root user `pi`; /workspace is pre-created (the provider
# mounts it, an anonymous volume when the source is empty or ephemeral).
#
# Host side (lib/runtime/run/index.ts):
#   PIWORK_SANDBOX_IMAGE=pi-runtime:dev
#   PIWORK_SANDBOX_CLI_PATH=/opt/pi/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js
#
# The Pi version equals @earendil-works/pi-coding-agent in package.json.
# Bump both together (AGENTS.md, Pi-first workflow).
ARG PI_CLI_VERSION=1.12.0
FROM node:22-bookworm-slim

# An ARG declared before FROM only applies to the FROM line; repeat it to
# allow --build-arg overrides inside the stage.
ARG PI_CLI_VERSION=1.12.0

# Mirrors, for restricted or slow networks. The defaults are the official
# sources; for example, from mainland China:
#   --build-arg NPM_REGISTRY=https://registry.npmmirror.com \
#   --build-arg APT_MIRROR=mirrors.ustc.edu.cn \
#   --build-arg PIP_INDEX_URL=https://mirrors.aliyun.com/pypi/simple/
ARG NPM_REGISTRY=https://registry.npmjs.org
# A Debian mirror host name; empty keeps deb.debian.org.
ARG APT_MIRROR=""
ARG PIP_INDEX_URL=https://pypi.org/simple
ARG TYPST_VERSION=0.15.1
# Set by BuildKit: amd64 or arm64.
ARG TARGETARCH

RUN groupadd --system pi \
  && useradd --system --gid pi --create-home --home-dir /home/pi --shell /bin/bash pi

# engines: node >=22.19 (fail at build time if the base image drifts)
RUN node -e "const [major, minor] = process.versions.node.split('.').map(Number); if (major !== 22 || minor < 19) process.exit(1)"

RUN npm install --omit=dev --registry="${NPM_REGISTRY}" --prefix /opt/pi "@earendil-works/pi-coding-agent@${PI_CLI_VERSION}" \
  && rm -rf /root/.npm

# System packages. LibreOffice converts legacy Office formats and exports
# PDF for the office-documents skill; Noto CJK is a hard requirement for
# Chinese documents, Liberation covers Latin font substitution. No Java and
# no desktop integration (--no-install-recommends). A missing package fails
# here, at build time, instead of inside a sandbox run.
RUN if [ -n "${APT_MIRROR}" ]; then \
      sed -i "s#deb.debian.org#${APT_MIRROR}#g" /etc/apt/sources.list.d/debian.sources; \
    fi \
  && apt-get -o Acquire::Retries=5 update \
  && apt-get -o Acquire::Retries=5 install -y --no-install-recommends \
      bash \
      ca-certificates \
      wget \
      xz-utils \
      python3 \
      python3-venv \
      fonts-liberation \
      fonts-noto-cjk \
      libreoffice-writer \
      libreoffice-calc \
      libreoffice-impress \
  && rm -rf /var/lib/apt/lists/* \
  && test -f /usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc \
  && soffice --version

# Every Python dependency of the system skills, read from the skills
# themselves through a build-time bind mount, so no skill source ends up in
# a layer. `python3` on PATH is this interpreter. Each declared package is
# imported once as a check: a missing wheel for this platform fails the
# build. reportlab, pypdf and lxml predate the system skills and stay for
# ad-hoc document scripts.
RUN --mount=type=bind,source=system-skills,target=/src/system-skills,readonly \
  python3 -m venv /opt/venv \
  && /opt/venv/bin/pip install --no-cache-dir --retries 10 --index-url "${PIP_INDEX_URL}" --upgrade pip \
  && cat /src/system-skills/*/requirements.txt > /tmp/system-skills.txt \
  && /opt/venv/bin/pip install --no-cache-dir --retries 10 --index-url "${PIP_INDEX_URL}" \
      -r /tmp/system-skills.txt reportlab pypdf lxml \
  && /opt/venv/bin/python - <<'PY'
import importlib
import importlib.metadata as metadata
import re

declared = []
for line in open("/tmp/system-skills.txt", encoding="utf-8"):
    line = line.split("#", 1)[0].strip()
    if line:
        declared.append(re.split(r"[\[<>=!~;\s]", line, maxsplit=1)[0])
normalize = lambda name: name.lower().replace("_", "-")
by_distribution = {
    normalize(dist): module
    for module, distributions in metadata.packages_distributions().items()
    for dist in distributions
}
missing = []
for name in declared:
    metadata.distribution(name)  # raises when the package is not installed
    module = by_distribution.get(normalize(name))
    if module is None:
        missing.append(name)
    else:
        importlib.import_module(module)
        print(f"import {module} ({name}) ok")
if missing:
    raise SystemExit(f"no importable top-level module for: {missing}")
PY
# Caches go to /tmp: the docker provider mounts the root filesystem read-only
# with a tmpfs on /tmp, so anything that writes under the home directory at
# import time (numba's on-disk cache for pymatting, dconf, ONNX Runtime
# telemetry) must be pointed elsewhere. A sandbox is ephemeral anyway.
ENV PATH="/opt/venv/bin:${PATH}" \
    PYTHONDONTWRITEBYTECODE=1 \
    XDG_CACHE_HOME=/tmp/.cache \
    NUMBA_CACHE_DIR=/tmp/numba-cache
# Bytecode is compiled up front: the sandbox root filesystem is read-only.
RUN python3 -m compileall -q /opt/venv/lib/python3.11/site-packages

# typst: typeset PDF generation. Upstream ships static musl binaries only;
# they run unchanged on this glibc base. Pinned for reproducible builds;
# bump TYPST_VERSION to upgrade.
RUN set -eu; \
    arch="${TARGETARCH:-$(uname -m)}"; \
    case "${arch}" in \
      amd64|x86_64) triple=x86_64-unknown-linux-musl ;; \
      arm64|aarch64) triple=aarch64-unknown-linux-musl ;; \
      *) echo "unsupported architecture: ${arch}" >&2; exit 1 ;; \
    esac; \
    for attempt in 1 2 3 4 5; do \
      wget -q --timeout=60 -O /tmp/typst.tar.xz \
        "https://github.com/typst/typst/releases/download/v${TYPST_VERSION}/typst-${triple}.tar.xz" && break; \
      echo "typst download failed (attempt ${attempt})" >&2; sleep 10; \
    done; \
    test -s /tmp/typst.tar.xz; \
    tar -xJf /tmp/typst.tar.xz -C /tmp; \
    mv "/tmp/typst-${triple}/typst" /usr/local/bin/typst; \
    chmod +x /usr/local/bin/typst; \
    rm -rf /tmp/typst.tar.xz "/tmp/typst-${triple}"; \
    typst --version

RUN mkdir -p /workspace \
  && chown -R pi:pi /opt/pi /workspace /home/pi

USER pi
WORKDIR /workspace

# The default background-removal model of the image-processing skill (~176 MB),
# placed once here so an offline sandbox can run `matting` without a
# download. The bytes are checked against the checksum rembg declares, so
# where they come from does not matter:
#   - a pre-fetched copy in docker/pi-runtime/assets/u2net.onnx, for slow or
#     offline networks (see the README there);
#   - otherwise U2NET_MODEL_URL, any store that serves the file; the transfer
#     resumes and retries, because the file is large.
ARG U2NET_MODEL_URL=https://github.com/danielgatis/rembg/releases/download/v0.0.0/u2net.onnx
# The checksum rembg's U2netSession declares for that file.
ARG U2NET_MODEL_MD5=60024c5c889badc19c04ad937298a77b
RUN --mount=type=bind,source=docker/pi-runtime/assets,target=/assets,readonly \
    U2NET_MODEL_URL="${U2NET_MODEL_URL}" U2NET_MODEL_MD5="${U2NET_MODEL_MD5}" python3 - <<'PY'
import hashlib
import os
import shutil
import subprocess
import sys
from rembg.sessions.u2net import U2netSession

directory = getattr(U2netSession, "model_dir", U2netSession.u2net_home)()
target = os.path.join(directory, "u2net.onnx")
os.makedirs(directory, exist_ok=True)
url = os.environ["U2NET_MODEL_URL"]
expected = os.environ["U2NET_MODEL_MD5"]
partial = f"{target}.part"

def md5(path):
    digest = hashlib.md5()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()

prefetched = "/assets/u2net.onnx"
if os.path.exists(prefetched) and md5(prefetched) == expected:
    shutil.copyfile(prefetched, target)
    print(f"u2net model taken from {prefetched}")
elif os.path.exists(prefetched):
    print(f"{prefetched} does not match md5 {expected}; downloading instead", file=sys.stderr)

if not (os.path.exists(target) and md5(target) == expected):
    for attempt in range(1, 11):
        # `wget -c` resumes an interrupted transfer instead of starting over.
        subprocess.run(
            ["wget", "-q", "-c", "--tries=1", "--timeout=60", "-O", partial, url],
            check=False,
        )
        size = os.path.getsize(partial) if os.path.exists(partial) else 0
        digest = md5(partial) if size else "-"
        if digest == expected:
            os.replace(partial, target)
            print(f"u2net model seeded from {url} ({size} bytes)")
            break
        print(f"attempt {attempt}: {size} bytes, md5 {digest}", file=sys.stderr)
    else:
        sys.exit("u2net model download failed")
PY
RUN python3 -c "from rembg import new_session; new_session('u2net'); print('u2net model loads')"

# Absolute path of the Pi CLI inside the sandbox (the host's
# PIWORK_SANDBOX_CLI_PATH must match).
ENV PIWORK_SANDBOX_CLI_PATH=/opt/pi/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js
