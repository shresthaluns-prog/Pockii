# Hosting Pockii on AWS EC2

This guide documents the complete AWS deployment implemented in this repository.
The deployment is intended for an AWS Academy Learner Lab or a small AWS
account. It is not intended to provide a highly available production
architecture.

## Approach

The application is deployed as:

- a React/Vite client built by GitHub Actions;
- an Express/Mongoose API running under PM2 on Ubuntu;
- Nginx serving the static client and proxying `/api/*` to the API on port 5000;
- MongoDB hosted outside AWS, such as MongoDB Atlas;
- CloudFront providing the public HTTPS URL;
- EC2, an Elastic IP, and a security group managed with CloudFormation;
- an EC2 key pair stored privately in AWS Systems Manager Parameter Store.

The public request path is:

```text
Browser -> CloudFront HTTPS -> EC2 public DNS over HTTP:80 -> Nginx -> API on 127.0.0.1:5000
                                                       |
                                                       -> static client files
```

The CloudFormation template is `infra/ec2-instance.yaml`, the Nginx
configuration is `infra/nginx-pockii.conf`, and the deployment workflow is
`.github/workflows/deploy.yml`.

The EC2 instance uses the default VPC and a public subnet. Before deployment,
the selected AWS region must have a default VPC and internet gateway available.

## AWS resources created

The stack creates or manages:

- one Ubuntu 24.04 EC2 instance;
- one `t2.micro` instance, where capacity permits;
- an 8 GB gp3 root volume;
- an Elastic IP associated with the instance;
- an RSA EC2 key pair;
- a security group allowing TCP ports 22 and 80 from `0.0.0.0/0`;
- a CloudFront distribution with a CloudFront default certificate;
- an SSM Parameter Store SecureString containing the generated EC2 private key.

No EC2 API port is exposed to the internet. MongoDB must be reached by outbound
connections from EC2. MongoDB Atlas network access must allow the Elastic IP,
not port 27017 on EC2.

No DuckDNS record or Certbot certificate is used. CloudFront terminates TLS and
routes HTTP traffic to Nginx.

## Prerequisites

You need:

- an AWS account or Learner Lab with EC2, CloudFormation, EIP, CloudFront,
  CloudFormation key-pair, EC2 key-pair, and SSM permissions;
- a GitHub repository containing this project;
- permission to configure the repository's Actions secrets and variables;
- a MongoDB database reachable from EC2;
- Node.js 22 for local validation;
- an SSH client for optional manual inspection.

The GitHub-hosted runner does not use a permanent AWS region or account secret
configuration. It reads credentials from repository secrets and settings from
repository variables.

## Configure GitHub Actions

Open **Settings -> Secrets and variables -> Actions** in the GitHub repository.

Add these repository secrets:

| Secret | Value |
|---|---|
| `AWS_ACCESS_KEY_ID` | Current AWS Academy or AWS access key |
| `AWS_SECRET_ACCESS_KEY` | Matching secret key |
| `AWS_SESSION_TOKEN` | Current temporary-session token |
| `MONGODB_URI` | Complete production MongoDB connection string |
| `ACCESS_TOKEN_SECRET` | Random secret of at least 32 characters |
| `CSRF_SECRET` | A different random secret of at least 32 characters |

Generate the application secrets locally with:

```powershell
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
```

Run the command twice and keep the two outputs different.

Add these repository variables:

| Variable | Value |
|---|---|
| `AWS_REGION` | Region enabled in the Learner Lab |
| `CFN_STACK_NAME` | CloudFormation stack name, such as `pockii-production` |

Keep secrets and MongoDB credentials on one line. Do not add them to source,
to client environment variables, or to a `VITE_*` variable.

The workflow creates and retrieves the EC2 private key automatically through
the stack's `SSMKeyPath` output. Do not create `EC2_SSH_PRIVATE_KEY`,
`EC2_KNOWN_HOSTS`, or any other key-pair secret for this workflow.

## MongoDB setup

MongoDB must allow the EC2 Elastic IP.

For MongoDB Atlas:

1. Run or rerun the CloudFormation deployment until the stack returns
   `PublicIP`.
2. Open **Security -> Network Access -> IP Access List**.
3. Add the Elastic IP with `/32`.
4. Wait for the network change to become active.
5. Rerun the GitHub Actions workflow.

An Atlas entry of `0.0.0.0/0` is not needed. If the CloudFormation stack is
deleted and recreated, the Elastic IP may change and the Atlas allowlist entry
must be updated.

Independently back up production data. CloudFormation stack deletion does not
preserve application or database backups.

## Deploy the application

1. Start or resume the Learner Lab.
2. Refresh the three AWS credential secrets if AWS issued new credentials.
3. Push to `main` or `master`, or open **Actions -> Build and deploy Pockii**
   and choose **Run workflow**.

Pushes from both `main` and `master` are supported. The workflow first tests and
builds the project, then deploys infrastructure and the application.

### What the build job does

The build runner:

1. checks out the pushed commit;
2. installs Node.js 22;
3. runs `npm --prefix client ci`;
4. runs the client test suite;
5. builds `client/dist`;
6. runs `npm --prefix server run check`;
7. uploads `client/dist` as `pockii-client-dist`.

A failed test or server check prevents deployment.

### What the deploy job does

The deployment job:

1. packages `client/dist` into a tar archive;
2. configures AWS using the temporary credential secrets;
3. reads the existing CloudFormation stack status;
4. starts a stopped EC2 instance if the stack already exists;
5. discovers the Ubuntu 24.04 AMI when a new stack is created;
6. deploys `infra/ec2-instance.yaml`;
7. discovers the instance's current public DNS name;
8. redeploys the CloudFront origin with the current EC2 public DNS name;
9. reads `PublicIP`, `PublicURL`, `InstanceId`, and `SSMKeyPath`;
10. retrieves the PEM key from SSM Parameter Store;
11. waits for EC2 and cloud-init;
12. copies the built client archive to the instance;
13. detaches the server checkout at the exact deployed commit;
14. writes `server/.env` on EC2;
15. installs production server dependencies;
16. installs the client build in `client/dist`;
17. copies the Nginx configuration and reloads Nginx;
18. starts or reloads PM2;
19. retries the API health check directly on EC2 at
    `http://127.0.0.1:5000/api/health` up to five times, with five seconds
    between attempts.

The health check runs inside the SSH deployment script, so it does not depend
on CloudFront distribution propagation. It requires the API to return HTTP 200
and `"database":"connected"`. If all attempts fail, the workflow prints recent
PM2 error logs and marks the deployment as failed.

The EC2-only MongoDB URI check validates that the value is a MongoDB URI and
that it matches the environment value supplied to SSH. It does not print the
URI or its credentials.

The server environment on EC2 is:

```text
NODE_ENV=production
PORT=5000
MONGODB_URI=<GitHub secret>
ACCESS_TOKEN_SECRET=<GitHub secret>
CSRF_SECRET=<GitHub secret>
CLIENT_ORIGINS=<CloudFront URL>
REFRESH_COOKIE_SAME_SITE=lax
```

The server is managed by `server/ecosystem.config.cjs` as one forked PM2 process
named `pockii-api`.

## First deployment

For a new stack:

1. Configure the GitHub secrets and variables.
2. Run the workflow.
3. Open **CloudFormation -> your stack -> Outputs**.
4. Copy `PublicIP` and add it to MongoDB Atlas if required.
5. Rerun the workflow if the Atlas allowlist was the only blocker.
6. Open the `PublicURL` output in a browser.

The application health endpoint, also used by the deployment workflow from
inside EC2, is:

```text
<PublicURL>/api/health
```

A healthy JSON response has HTTP status `200` and contains:

```json
{"database":"connected"}
```

The API returns status `503` and `"database":"disconnected"` while MongoDB is
unavailable or the URI is invalid.

MongoDB startup failures are logged as `MongoDB connection error:` followed by
the connection error message. The error is rethrown so the API does not start
without a database connection; inspect `pm2 logs pockii-api` for details.

The workflow does not create an application login or seed MongoDB. Default
categories are assigned for registered accounts or on login. To seed all users'
missing categories manually, SSH to EC2 and run:

```bash
cd /var/www/pockii/server
npm run seed:categories
```

## Normal redeployment

Push a commit or manually run the workflow. The workflow will:

- build and test the new commit;
- start the EC2 instance if it is stopped;
- reuse the Elastic IP and CloudFormation stack;
- discover the current EC2 public DNS name;
- refresh the CloudFront origin;
- deploy the exact commit through `git fetch` and detached `git checkout`;
- reload the API and Nginx;
- verify `/api/health`.

The Elastic IP and CloudFront URL remain associated with the stack across
ordinary stop/start operations.

## Manual inspection

Open the stack outputs and retrieve the private key from SSM with:

```powershell
aws ssm get-parameter `
  --name "<SSMKeyPath>" `
  --with-decryption `
  --query Parameter.Value `
  --output text > pockii.pem
```

Set key permissions with `chmod 600 pockii.pem` in a Unix-like shell. Connect
using the `PublicIP` output:

```bash
ssh -i pockii.pem ubuntu@<PublicIP>
```

Useful instance commands:

```bash
sudo cloud-init status --long
pm2 status
pm2 describe pockii-api
pm2 logs pockii-api
sudo nginx -t
sudo systemctl status nginx
curl --fail http://127.0.0.1:5000/api/health
```

The Nginx root is `/var/www/pockii/client/dist`, and the API checkout is
`/var/www/pockii`.

To inspect the effective production environment without exposing it:

```bash
cd /var/www/pockii/server
sed -E 's/=.*/=<redacted>/' .env
```

Do not copy or publish the contents of `server/.env`.

## Troubleshooting

- **Workflow cannot authenticate:** Learner Lab credentials expire. Refresh
  `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, and `AWS_SESSION_TOKEN`.
- **Stack creation fails:** confirm AWS_REGION is enabled and permits
  CloudFormation, EC2, key pairs, Elastic IPs, CloudFront, and SSM.
- **CloudFormation reports no public subnet or DNS:** confirm that the default
  VPC and internet gateway exist in the selected region.
- **EC2 is stopped or unreachable:** rerun the workflow. Its normal deployment
  path starts a stopped instance and waits for status.
- **EC2 instance is terminated:** delete the stack, wait for `DELETE_COMPLETE`,
  and rerun the workflow to create a fresh instance.
- **Health check says disconnected:** verify `MONGODB_URI`, Atlas credentials,
  database name, DNS, and the `/32` Atlas network allowlist entry.
- **Browser reports CORS errors:** `CLIENT_ORIGINS` is set to the generated
  CloudFront URL. Keep CloudFront as the browser origin and avoid mixing HTTP
  and HTTPS origins.
- **Login or refresh cookies are missing:** production cookies require HTTPS.
  Open the application through `PublicURL`, not the EC2 HTTP address.
- **Auth requests return 403:** send the allowed `Origin` and matching
  `X-CSRF-Token` on refresh/logout requests.
- **Cloud-init did not finish:** inspect
  `sudo cloud-init status --long` and `/var/log/cloud-init-output.log`.
- **PM2 is not running:** run `pm2 logs pockii-api --err --lines 40 --nostream`
  and verify the production environment file.
- **Nginx returns 502:** confirm port 5000 is listening with
  `curl http://127.0.0.1:5000/api/health`; also run `sudo nginx -t`.
- **GitHub deploys fail with a repository clone error:** the EC2 clone URL must
  be publicly accessible during cloud-init. Private repositories require
  additional read credentials and are not supported by the current template.
- **AWS permissions deny Elastic IP or CloudFront:** an instructor or account
  administrator must enable the relevant Learner Lab permissions. The workflow
  cannot bypass AWS authorization.

## Security notes

- SSH is exposed to `0.0.0.0/0` in this Learner Lab design so the workflow can
  retrieve and use the instance key.
- The deployment trusts the first-seen SSH host key and does not use a pinned
  host-key secret.
- For a long-lived deployment, prefer AWS Systems Manager Session Manager,
  restrict SSH to known source ranges, remove public SSH, and verify the EC2
  host key before deployment.
- The private key is decrypted only to a runner temporary PEM file with mode
  `600`. The runner deletes its temporary files after the job.
- Keep AWS and MongoDB credentials out of source control and GitHub Actions
  logs. The workflow redacts SSH logs and redacts MongoDB URI patterns in PM2
  error output.
- `server/.env` is created with `umask 077`, limiting it to the ubuntu/owner
  account. Rotate secrets if they are exposed.

## Teardown

In AWS, open **CloudFormation -> your stack -> Delete** and wait for
`DELETE_COMPLETE`.

Deleting the stack removes:

- the EC2 instance;
- the generated key pair;
- the SSM key parameter;
- the Elastic IP;
- the security group;
- the CloudFront distribution.

Deleting the stack does not delete MongoDB data in Atlas or another external
database. Delete external database users or allowlist entries separately.
