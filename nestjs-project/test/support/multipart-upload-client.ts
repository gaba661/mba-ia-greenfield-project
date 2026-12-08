import { readFile } from 'node:fs/promises';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types';

/** Most part numbers one `part-urls` call may ask for. */
const PART_URLS_BATCH_SIZE = 100;

export interface UploadSession {
  publicId: string;
  partSizeBytes: number;
  partCount: number;
}

export interface CompletedPart {
  partNumber: number;
  etag: string;
}

export interface UploadOptions {
  title: string;
  contentType: string;
  /** Stop after PUTting this many parts, without completing the upload. */
  stopAfterParts?: number;
}

export interface UploadResult {
  session: UploadSession;
  /** Part numbers PUT to the storage by this call, in order. */
  putPartNumbers: number[];
  /** HTTP status of `upload/complete`; absent when the upload was stopped. */
  completeStatus?: number;
}

interface PartUrlsBody {
  parts: { partNumber: number; url: string }[];
}

interface UploadedPartsBody extends UploadSession {
  uploadedParts: { partNumber: number; etag: string; sizeBytes: number }[];
}

/**
 * Scripted browser-side upload client: initiates the upload, asks for part
 * URLs in batches, PUTs each `partSizeBytes` slice of the file straight to the
 * storage, collects the ETags and completes. An upload can stop after N parts
 * and resume later from `GET …/upload/parts` (phase-03-videos/TD-07).
 */
export class MultipartUploadClient {
  constructor(
    private readonly app: INestApplication<App>,
    private readonly accessToken: string,
  ) {}

  /** Whole flow: initiate, PUT parts and complete (unless stopped early). */
  async upload(file: string, options: UploadOptions): Promise<UploadResult> {
    const bytes = await readFile(file);
    const initiated = await this.authed(
      this.http().post('/videos').send({
        title: options.title,
        sizeBytes: bytes.length,
        contentType: options.contentType,
      }),
    );
    if (initiated.status !== 201) {
      throw new Error(
        `POST /videos answered ${initiated.status}: ${initiated.text}`,
      );
    }
    const session = initiated.body as UploadSession;

    const allParts = range(1, session.partCount);
    const toSend =
      options.stopAfterParts === undefined
        ? allParts
        : allParts.slice(0, options.stopAfterParts);
    const sent = await this.putParts(session, bytes, toSend);

    if (toSend.length < allParts.length) {
      return { session, putPartNumbers: toSend };
    }
    const completeStatus = await this.complete(session.publicId, sent);
    return { session, putPartNumbers: toSend, completeStatus };
  }

  /**
   * Resumes an interrupted upload: lists the parts the storage already holds,
   * PUTs only the missing ones and completes with every part's ETag.
   */
  async resume(file: string, publicId: string): Promise<UploadResult> {
    const bytes = await readFile(file);
    const listed = await this.authed(
      this.http().get(`/videos/${publicId}/upload/parts`),
    );
    if (listed.status !== 200) {
      throw new Error(
        `GET /videos/${publicId}/upload/parts answered ${listed.status}: ${listed.text}`,
      );
    }
    const body = listed.body as UploadedPartsBody;
    const session: UploadSession = {
      publicId: body.publicId,
      partSizeBytes: body.partSizeBytes,
      partCount: body.partCount,
    };
    const received = new Set(body.uploadedParts.map((p) => p.partNumber));
    const missing = range(1, session.partCount).filter((n) => !received.has(n));

    const sent = await this.putParts(session, bytes, missing);
    const parts = [
      ...body.uploadedParts.map(({ partNumber, etag }) => ({
        partNumber,
        etag,
      })),
      ...sent,
    ];
    const completeStatus = await this.complete(publicId, parts);
    return { session, putPartNumbers: missing, completeStatus };
  }

  private async putParts(
    session: UploadSession,
    bytes: Buffer,
    partNumbers: number[],
  ): Promise<CompletedPart[]> {
    const completed: CompletedPart[] = [];
    for (let i = 0; i < partNumbers.length; i += PART_URLS_BATCH_SIZE) {
      const batch = partNumbers.slice(i, i + PART_URLS_BATCH_SIZE);
      const urls = await this.authed(
        this.http()
          .post(`/videos/${session.publicId}/upload/part-urls`)
          .send({ partNumbers: batch }),
      );
      if (urls.status !== 200) {
        throw new Error(
          `POST …/upload/part-urls answered ${urls.status}: ${urls.text}`,
        );
      }
      for (const { partNumber, url } of (urls.body as PartUrlsBody).parts) {
        const start = (partNumber - 1) * session.partSizeBytes;
        const slice = bytes.subarray(start, start + session.partSizeBytes);
        const put = await fetch(url, {
          method: 'PUT',
          body: new Uint8Array(slice),
        });
        const etag = put.headers.get('etag');
        if (put.status !== 200 || !etag) {
          throw new Error(
            `PUT of part ${partNumber} answered ${put.status} (ETag ${etag})`,
          );
        }
        completed.push({ partNumber, etag });
      }
    }
    return completed;
  }

  private async complete(
    publicId: string,
    parts: CompletedPart[],
  ): Promise<number> {
    const res = await this.authed(
      this.http().post(`/videos/${publicId}/upload/complete`).send({ parts }),
    );
    return res.status;
  }

  private http() {
    return request(this.app.getHttpServer());
  }

  private authed(req: request.Test): request.Test {
    return req.set('Authorization', `Bearer ${this.accessToken}`);
  }
}

const range = (from: number, to: number): number[] =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i);
