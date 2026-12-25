# The image of the `backup` and `restore` services: PostgreSQL's own tools, the same version as the `db` service, and
# rclone for the encrypted copy in S3-compatible storage. The script itself is mounted (deploy/backup.sh).
FROM rclone/rclone:1.76.1 AS rclone

FROM postgres:16
COPY --from=rclone /usr/local/bin/rclone /usr/local/bin/
COPY --from=rclone /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/
