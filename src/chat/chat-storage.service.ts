import { Injectable } from '@nestjs/common';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, join, resolve } from 'node:path';

const EXTENSIONS: Record<string, string> = {
  'application/pdf': '.pdf',
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
};

@Injectable()
export class ChatStorageService {
  private readonly root = resolve(
    process.env.CHAT_STORAGE_PATH ?? join(process.cwd(), 'private-storage', 'chat'),
  );

  async save(buffer: Buffer, mimeType: string): Promise<string> {
    const extension = EXTENSIONS[mimeType];
    if (!extension) throw new Error('Unsupported chat attachment type');
    const storageKey = `${randomUUID()}${extension}`;
    if (this.driver() === 's3') {
      await this.s3Request('PUT', storageKey, buffer, mimeType);
      return storageKey;
    }
    await mkdir(this.root, { recursive: true });
    await writeFile(this.resolveKey(storageKey), buffer, { flag: 'wx', mode: 0o600 });
    return storageKey;
  }

  async read(storageKey: string): Promise<Buffer> {
    if (this.driver() === 's3') {
      const response = await this.s3Request('GET', storageKey);
      return Buffer.from(await response.arrayBuffer());
    }
    return readFile(this.resolveKey(storageKey));
  }

  async delete(storageKey: string): Promise<void> {
    if (this.driver() === 's3') {
      await this.s3Request('DELETE', storageKey, undefined, undefined, true);
      return;
    }
    try {
      await unlink(this.resolveKey(storageKey));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }

  private driver(): 'local' | 's3' {
    const configured = process.env.CHAT_STORAGE_DRIVER;
    const driver = configured ?? (process.env.NODE_ENV === 'production' ? 's3' : 'local');
    if (driver !== 'local' && driver !== 's3') throw new Error('CHAT_STORAGE_DRIVER must be local or s3');
    return driver;
  }

  private resolveKey(storageKey: string): string {
    if (basename(storageKey) !== storageKey || extname(storageKey).length === 0) {
      throw new Error('Invalid storage key');
    }
    const filePath = resolve(this.root, storageKey);
    if (dirname(filePath) !== this.root) throw new Error('Invalid storage key');
    return filePath;
  }

  private async s3Request(
    method: 'PUT' | 'GET' | 'DELETE',
    storageKey: string,
    body?: Buffer,
    contentType?: string,
    allowNotFound = false,
  ): Promise<Response> {
    const endpoint = process.env.CHAT_S3_ENDPOINT;
    const bucket = process.env.CHAT_S3_BUCKET;
    const accessKey = process.env.CHAT_S3_ACCESS_KEY_ID;
    const secretKey = process.env.CHAT_S3_SECRET_ACCESS_KEY;
    const region = process.env.CHAT_S3_REGION ?? 'auto';
    if (!endpoint || !bucket || !accessKey || !secretKey) {
      throw new Error('S3 chat storage configuration is incomplete');
    }
    if (basename(storageKey) !== storageKey || extname(storageKey).length === 0) {
      throw new Error('Invalid storage key');
    }
    const url = new URL(endpoint);
    if (
      (process.env.NODE_ENV === 'production' && url.protocol !== 'https:') ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    ) {
      throw new Error('S3 chat storage endpoint must be a clean HTTPS URL in production');
    }
    url.pathname = `${url.pathname.replace(/\/$/, '')}/${bucket}/${storageKey}`;
    const payloadHash = createHash('sha256').update(body ?? Buffer.alloc(0)).digest('hex');
    const now = new Date();
    const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
    const dateStamp = amzDate.slice(0, 8);
    const headers: Record<string, string> = {
      host: url.host,
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': amzDate,
    };
    if (contentType) headers['content-type'] = contentType;
    const signedHeaders = Object.keys(headers).sort().join(';');
    const canonicalHeaders = Object.keys(headers).sort().map((key) => `${key}:${headers[key].trim()}\n`).join('');
    const canonicalRequest = [method, url.pathname, '', canonicalHeaders, signedHeaders, payloadHash].join('\n');
    const scope = `${dateStamp}/${region}/s3/aws4_request`;
    const stringToSign = [
      'AWS4-HMAC-SHA256',
      amzDate,
      scope,
      createHash('sha256').update(canonicalRequest).digest('hex'),
    ].join('\n');
    const hmac = (key: Buffer | string, value: string) => createHmac('sha256', key).update(value).digest();
    const dateKey = hmac(`AWS4${secretKey}`, dateStamp);
    const regionKey = hmac(dateKey, region);
    const serviceKey = hmac(regionKey, 's3');
    const signingKey = hmac(serviceKey, 'aws4_request');
    const signature = createHmac('sha256', signingKey).update(stringToSign).digest('hex');
    const requestHeaders = { ...headers };
    delete requestHeaders.host;
    requestHeaders.authorization = `AWS4-HMAC-SHA256 Credential=${accessKey}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
    const response = await fetch(url, {
      method,
      headers: requestHeaders,
      ...(body ? { body: new Uint8Array(body) } : {}),
    });
    if (allowNotFound && response.status === 404) return response;
    if (!response.ok) throw new Error(`S3 chat storage request failed with status ${response.status}`);
    return response;
  }
}