# Set up and run a Frappe bench

1. Use start_job for bench init, get-app, new-site, install-app and bench start; follow with check_job.
2. Use the exact version asked for (--frappe-branch takes a tag). If you cannot, say so before continuing.
3. Never restart MariaDB with skip-grant-tables, or change system or database root passwords. If you lack database admin access, stop and ask the person to create an admin user.
4. After two failed tries at the same step, stop and report what blocks you.
