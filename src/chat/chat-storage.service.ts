import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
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
    if (!extension) {
      throw new Error('Unsupported chat attachment type');
    }
    await mkdir(this.root, { recursive: true });
    const storageKey = `${randomUUID()}${extension}`;
    await writeFile(this.resolveKey(storageKey), buffer, { flag: 'wx', mode: 0o600 });
    return storageKey;
  }

  async read(storageKey: string): Promise<Buffer> {
    return readFile(this.resolveKey(storageKey));
  }

  async delete(storageKey: string): Promise<void> {
    try {
      await unlink(this.resolveKey(storageKey));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error;
      }
    }
  }

  private resolveKey(storageKey: string): string {
    if (basename(storageKey) !== storageKey || extname(storageKey).length === 0) {
      throw new Error('Invalid storage key');
    }
    const filePath = resolve(this.root, storageKey);
    if (dirname(filePath) !== this.root) {
      throw new Error('Invalid storage key');
    }
    return filePath;
  }
}