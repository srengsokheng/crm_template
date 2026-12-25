# Backups of the CRM (the "backup" and "restore" services in docker-compose.prod.yml).
# The same PostgreSQL version as the "db" service, for pg_dump; rclone copies attachments and the off-server backups.
FROM rclone/rclone:1.76.1 AS rclone

FROM postgres:16
COPY --from=rclone /usr/local/bin/rclone /usr/local/bin/
COPY --from=rclone /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/
COPY crm-backup /usr/local/bin/
# The attachments volume is mounted here. It belongs to the app's user (node, 1000), also when this image sees it first.
RUN install -d -o 1000 -g 1000 /files
ENTRYPOINT ["crm-backup"]
CMD ["schedule"]
