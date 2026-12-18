# LoreHelm 备份与恢复

使用原部署的 Compose 项目和对应的 MongoDB 版本。私下备份部署配置，保留读取已加密连接凭据所需的密钥。

```sh
umask 077
docker compose exec -T mongodb mongodump --db LoreHelm --archive --gzip > lorehelm.archive
```

先将备份恢复到独立数据库，核对租户和会话后再切换。

```sh
docker compose exec -T mongodb mongorestore --archive --gzip   --nsFrom='LoreHelm.*' --nsTo='lorehelm_restore_check.*' < lorehelm.archive
```

这里的归档覆盖 MongoDB。上传文件和本地 RAG 数据库需要另外备份。实际冒烟测试中，合成租户在重启后仍存在，也能恢复到独立 MongoDB 数据库。
