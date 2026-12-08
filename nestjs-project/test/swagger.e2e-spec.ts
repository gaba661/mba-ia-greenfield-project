import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { SwaggerModule } from '@nestjs/swagger';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { DomainExceptionFilter } from '../src/common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../src/common/filters/validation-exception.filter';
import { buildSwaggerConfig } from '../src/swagger/swagger-document';

interface OpenApiOperation {
  responses: Record<string, { content?: Record<string, { schema?: unknown }> }>;
  requestBody?: { content: Record<string, { schema: { $ref?: string } }> };
}

interface OpenApiDocument {
  paths: Record<string, Record<string, OpenApiOperation>>;
  components: { schemas: Record<string, { required?: string[] }> };
}

const ERROR_ENVELOPE_REF = '#/components/schemas/ApiErrorEnvelope';

/** Error responses each `/videos` operation documents, by method and path. */
const VIDEO_OPERATIONS: [string, string, string[]][] = [
  ['post', '/videos', ['400', '401', '422']],
  [
    'post',
    '/videos/{publicId}/upload/part-urls',
    ['400', '401', '404', '409', '422'],
  ],
  ['get', '/videos/{publicId}/upload/parts', ['401', '404', '409']],
  [
    'post',
    '/videos/{publicId}/upload/complete',
    ['400', '401', '404', '409', '422'],
  ],
  ['delete', '/videos/{publicId}/upload', ['401', '404', '409']],
  ['get', '/videos/{publicId}', ['404']],
];

async function createApp(withSwagger: boolean): Promise<INestApplication<App>> {
  const moduleFixture = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();

  const app = moduleFixture.createNestApplication<INestApplication<App>>();
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  app.useGlobalFilters(
    new DomainExceptionFilter(),
    new ValidationExceptionFilter(),
  );

  if (withSwagger) {
    const document = SwaggerModule.createDocument(app, buildSwaggerConfig());
    SwaggerModule.setup('api/docs', app, document, {
      customSiteTitle: 'StreamTube API Docs',
      swaggerOptions: { persistAuthorization: true },
    });
  }

  await app.init();
  return app;
}

describe('Swagger endpoints (e2e)', () => {
  describe('when SWAGGER_ENABLED=true', () => {
    let app: INestApplication<App>;

    beforeAll(async () => {
      process.env.SWAGGER_ENABLED = 'true';
      app = await createApp(true);
    });

    afterAll(async () => {
      await app.close();
      delete process.env.SWAGGER_ENABLED;
    });

    it('GET /api/docs returns 200 with HTML containing the custom title', async () => {
      const res = await request(app.getHttpServer())
        .get('/api/docs')
        .expect(200);
      expect(res.headers['content-type']).toMatch(/text\/html/);
      expect(res.text).toContain('StreamTube API Docs');
    });

    it('GET /api/docs-json returns 200 with valid OpenAPI JSON', async () => {
      const res = await request(app.getHttpServer())
        .get('/api/docs-json')
        .expect(200);
      expect(res.headers['content-type']).toMatch(/application\/json/);
      const doc = res.body as Record<string, unknown>;
      expect((doc.info as Record<string, unknown>).title).toBe(
        'StreamTube API',
      );
      expect(
        (doc.components as Record<string, unknown>)?.securitySchemes as Record<
          string,
          unknown
        >,
      ).toMatchObject({
        'access-token': { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
      });
    });

    it.each(VIDEO_OPERATIONS)(
      'documents %s %s with its error responses as ApiErrorEnvelope',
      async (method, path, errorStatuses) => {
        const res = await request(app.getHttpServer())
          .get('/api/docs-json')
          .expect(200);
        const doc = res.body as OpenApiDocument;

        const operation = doc.paths[path]?.[method];

        expect(operation).toBeDefined();
        for (const status of errorStatuses) {
          expect(
            operation.responses[status]?.content?.['application/json']?.schema,
          ).toEqual({ $ref: ERROR_ENVELOPE_REF });
        }
      },
    );

    it('documents the POST /videos body with title, sizeBytes and contentType required', async () => {
      const res = await request(app.getHttpServer())
        .get('/api/docs-json')
        .expect(200);
      const doc = res.body as OpenApiDocument;

      const ref =
        doc.paths['/videos'].post.requestBody?.content['application/json']
          .schema.$ref;

      expect(ref).toBe('#/components/schemas/InitiateUploadDto');
      expect(doc.components.schemas.InitiateUploadDto.required).toEqual(
        expect.arrayContaining(['title', 'sizeBytes', 'contentType']),
      );
    });

    it('GET /api/docs-yaml returns 200 with YAML content', async () => {
      const res = await request(app.getHttpServer())
        .get('/api/docs-yaml')
        .expect(200);
      expect(res.headers['content-type']).toMatch(/yaml/);
    });
  });

  describe('when SWAGGER_ENABLED is not set', () => {
    let app: INestApplication<App>;

    beforeAll(async () => {
      delete process.env.SWAGGER_ENABLED;
      app = await createApp(false);
    });

    afterAll(async () => {
      await app.close();
    });

    it('GET /api/docs returns 404', async () => {
      await request(app.getHttpServer()).get('/api/docs').expect(404);
    });

    it('GET /api/docs-json returns 404', async () => {
      await request(app.getHttpServer()).get('/api/docs-json').expect(404);
    });

    it('GET /api/docs-yaml returns 404', async () => {
      await request(app.getHttpServer()).get('/api/docs-yaml').expect(404);
    });
  });
});
