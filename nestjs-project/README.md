<p align="center">
  <a href="http://nestjs.com/" target="blank"><img src="https://nestjs.com/img/logo-small.svg" width="120" alt="Nest Logo" /></a>
</p>

[circleci-image]: https://img.shields.io/circleci/build/github/nestjs/nest/master?token=abc123def456
[circleci-url]: https://circleci.com/gh/nestjs/nest

  <p align="center">A progressive <a href="http://nodejs.org" target="_blank">Node.js</a> framework for building efficient and scalable server-side applications.</p>
    <p align="center">
<a href="https://www.npmjs.com/~nestjscore" target="_blank"><img src="https://img.shields.io/npm/v/@nestjs/core.svg" alt="NPM Version" /></a>
<a href="https://www.npmjs.com/~nestjscore" target="_blank"><img src="https://img.shields.io/npm/l/@nestjs/core.svg" alt="Package License" /></a>
<a href="https://www.npmjs.com/~nestjscore" target="_blank"><img src="https://img.shields.io/npm/dm/@nestjs/common.svg" alt="NPM Downloads" /></a>
<a href="https://circleci.com/gh/nestjs/nest" target="_blank"><img src="https://img.shields.io/circleci/build/github/nestjs/nest/master" alt="CircleCI" /></a>
<a href="https://discord.gg/G7Qnnhy" target="_blank"><img src="https://img.shields.io/badge/discord-online-brightgreen.svg" alt="Discord"/></a>
<a href="https://opencollective.com/nest#backer" target="_blank"><img src="https://opencollective.com/nest/backers/badge.svg" alt="Backers on Open Collective" /></a>
<a href="https://opencollective.com/nest#sponsor" target="_blank"><img src="https://opencollective.com/nest/sponsors/badge.svg" alt="Sponsors on Open Collective" /></a>
  <a href="https://paypal.me/kamilmysliwiec" target="_blank"><img src="https://img.shields.io/badge/Donate-PayPal-ff3f59.svg" alt="Donate us"/></a>
    <a href="https://opencollective.com/nest#sponsor"  target="_blank"><img src="https://img.shields.io/badge/Support%20us-Open%20Collective-41B883.svg" alt="Support us"></a>
  <a href="https://twitter.com/nestframework" target="_blank"><img src="https://img.shields.io/twitter/follow/nestframework.svg?style=social&label=Follow" alt="Follow us on Twitter"></a>
</p>
  <!--[![Backers on Open Collective](https://opencollective.com/nest/backers/badge.svg)](https://opencollective.com/nest#backer)
  [![Sponsors on Open Collective](https://opencollective.com/nest/sponsors/badge.svg)](https://opencollective.com/nest#sponsor)-->

## Description

[Nest](https://github.com/nestjs/nest) framework TypeScript starter repository.

## Development environment

Everything runs in Docker Compose (`docker compose up -d`). Services:

| Service | Purpose | Port(s) |
|---------|---------|---------|
| `nestjs-api` | NestJS API (image includes `ffmpeg`/`ffprobe`) | `3000` |
| `db` | PostgreSQL 17 | `5432` |
| `mailpit` | SMTP capture and web UI | `1025`, `8025` |
| `redis` | Redis 8 for the BullMQ video queues (`noeviction`, AOF) | `6379` |
| `storage` | SILO (MinIO fork), S3-compatible object storage for videos and thumbnails | `9000` (S3 API), `9001` (console) |
| `storage-init` | One-shot job (`docker/storage-init.sh`): creates `S3_BUCKET` and `S3_TEST_BUCKET` and sets their CORS; idempotent | — |
| `video-worker` | Queue consumers: video processing and the hourly maintenance sweep (same image and code as the API, `npm run start:worker:dev`, no HTTP server) | — |

Copy `.env.example` to `.env` before the first `up`: Compose reads the `S3_*` keys from it to configure the storage credentials and buckets. `S3_PUBLIC_ENDPOINT` must be the storage address the browser reaches (presigned URLs are signed for that host). `STORAGE_CORS_ALLOWED_ORIGINS` lists the frontend origins allowed to upload parts directly to the bucket.

Readiness checks:

```bash
docker compose ps                                   # all long-running services up/healthy
docker compose exec db pg_isready -U streamtube
docker compose exec redis redis-cli ping            # PONG
docker compose exec storage curl -fsS http://localhost:9000/minio/health/live
docker compose ps -a storage-init                   # Exited (0)
```

Buckets are private: every direct access to the storage uses a presigned URL issued by the API.

### First run and the video worker

On a fresh clone, run `npm install` inside the container after the first `up`:

```bash
docker compose up -d
docker compose exec nestjs-api npm install
```

Until `node_modules` exists, `video-worker` cannot start and exits; it has `restart: unless-stopped`, so Docker keeps retrying (with a growing delay, up to about a minute) and it starts consuming on its own once the install finishes. To start it right away:

```bash
docker compose restart video-worker
docker compose logs -f video-worker   # [VideoWorker] Connected to Redis ... consuming "video-processing" ... and "video-maintenance"
```

Video processing and the sweep run only in `video-worker`: without it, uploaded videos stay in `processing`.

## Project setup

```bash
$ npm install
```

## Compile and run the project

```bash
# development
$ npm run start

# watch mode
$ npm run start:dev

# production mode
$ npm run start:prod
```

## Run tests

```bash
# unit tests
$ npm run test

# e2e tests
$ npm run test:e2e

# test coverage
$ npm run test:cov
```

## Deployment

When you're ready to deploy your NestJS application to production, there are some key steps you can take to ensure it runs as efficiently as possible. Check out the [deployment documentation](https://docs.nestjs.com/deployment) for more information.

If you are looking for a cloud-based platform to deploy your NestJS application, check out [Mau](https://mau.nestjs.com), our official platform for deploying NestJS applications on AWS. Mau makes deployment straightforward and fast, requiring just a few simple steps:

```bash
$ npm install -g @nestjs/mau
$ mau deploy
```

With Mau, you can deploy your application in just a few clicks, allowing you to focus on building features rather than managing infrastructure.

## Resources

Check out a few resources that may come in handy when working with NestJS:

- Visit the [NestJS Documentation](https://docs.nestjs.com) to learn more about the framework.
- For questions and support, please visit our [Discord channel](https://discord.gg/G7Qnnhy).
- To dive deeper and get more hands-on experience, check out our official video [courses](https://courses.nestjs.com/).
- Deploy your application to AWS with the help of [NestJS Mau](https://mau.nestjs.com) in just a few clicks.
- Visualize your application graph and interact with the NestJS application in real-time using [NestJS Devtools](https://devtools.nestjs.com).
- Need help with your project (part-time to full-time)? Check out our official [enterprise support](https://enterprise.nestjs.com).
- To stay in the loop and get updates, follow us on [X](https://x.com/nestframework) and [LinkedIn](https://linkedin.com/company/nestjs).
- Looking for a job, or have a job to offer? Check out our official [Jobs board](https://jobs.nestjs.com).

## Support

Nest is an MIT-licensed open source project. It can grow thanks to the sponsors and support by the amazing backers. If you'd like to join them, please [read more here](https://docs.nestjs.com/support).

## Stay in touch

- Author - [Kamil Myśliwiec](https://twitter.com/kammysliwiec)
- Website - [https://nestjs.com](https://nestjs.com/)
- Twitter - [@nestframework](https://twitter.com/nestframework)

## License

Nest is [MIT licensed](https://github.com/nestjs/nest/blob/master/LICENSE).
