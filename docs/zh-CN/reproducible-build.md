# RAG 镜像的依赖构建

Compose 中的 RAG 服务在 Linux x86-64 上使用经过测试的 CPython 3.12
依赖组合。`services/rag-api/requirements.lite.txt` 记录直接依赖，平台锁文件
记录容器使用的完整依赖、官方 PyPI 文件地址及 SHA-256，包括现有 PyTorch
构建所需的 CUDA wheel。

```sh
docker compose build --progress plain rag_api
```

下载因网络中断时，在同一个 BuildKit builder 上重跑命令。构建会复用通过
校验的文件，并行补齐剩余依赖。pip 离线安装时会再次校验锁文件。Compose
构建支持标准代理环境变量，请在本地配置代理值。

其他架构通过官方 PyPI 解析 `requirements.lite.txt`。此平台锁和相应验收
结果适用于 x86-64。
