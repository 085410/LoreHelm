# Official image manifest resolved by read-only Registry GET on 2026-10-17.
ARG BASE_IMAGE=python:3.12-slim-bookworm@sha256:34386ef0cb081344d7ec1c103ba398e6e9f64e9ab3a1509accc92a4e24a07258
FROM ${BASE_IMAGE}
ENV OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1 MKL_NUM_THREADS=1 NUMEXPR_NUM_THREADS=1
ARG DEBIAN_SNAPSHOT=20261001T000000Z
RUN rm -f /etc/apt/sources.list.d/debian.sources && \
    printf 'deb [check-valid-until=no] https://snapshot.debian.org/archive/debian/%s bookworm main\n' "$DEBIAN_SNAPSHOT" > /etc/apt/sources.list && \
    apt-get -o Acquire::Check-Valid-Until=false -o Acquire::Retries=2 -o Acquire::https::Timeout=30 update && \
    apt-get -o Acquire::Retries=2 -o Acquire::https::Timeout=30 install -y --no-install-recommends libreoffice-writer libreoffice-calc python3-uno fonts-noto-cjk poppler-utils && \
    rm -rf /var/lib/apt/lists/*
COPY requirements.lock /opt/lorehelm/requirements.lock
RUN pip install --no-cache-dir --require-hashes -r /opt/lorehelm/requirements.lock
ENV HOME=/tmp MPLCONFIGDIR=/tmp/matplotlib XDG_CACHE_HOME=/tmp/.cache
COPY fonts/NotoEmoji.ttf /usr/local/share/fonts/NotoEmoji.ttf
COPY fonts/OFL.txt fonts/manifest.json /usr/share/doc/lorehelm-noto-emoji/
RUN echo 'de6c18832938afc99caf132b39d6a30a19bac7f2e812e28db2535b4608d27551  /usr/local/share/fonts/NotoEmoji.ttf' | sha256sum --check --strict
COPY runner.py probe.py pdf.py spreadsheet.py data.py report.py /opt/lorehelm/
COPY brand /opt/lorehelm/brand
RUN printf '{"profile":"python-doc-v1","reportRendering":{"version":3,"module":"/opt/lorehelm/report.py","dataModule":"/opt/lorehelm/data.py"},"spreadsheet":{"version":1,"command":"/usr/bin/python3 -I /opt/lorehelm/spreadsheet.py INPUT.xlsx OUTPUT.xlsx","engine":"LibreOffice Calc calculateAll","macros":false,"externalLinks":false},"pdfInspection":{"version":1,"command":"python -I /opt/lorehelm/pdf.py","maxPages":20,"maxTextBytes":1048576,"ocr":false}}\n' > /opt/lorehelm/profile.json && chmod -R a-w /opt/lorehelm
LABEL lorehelm.profile="python-doc-v1"
USER 65532:65532
WORKDIR /workspace
