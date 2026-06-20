import { randomUUID } from 'node:crypto';
import {
  BadGatewayException,
  BadRequestException,
  Controller,
  Inject,
  Logger,
  Param,
  Post,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { RequirePermissions } from '../identity/require-permissions.decorator';
import { PERMISSIONS } from '../identity/permissions';
import { STORAGE_PROVIDER, type StorageProvider } from '../../shared/storage/storage-provider';

// Image extensions we accept for an event poster, keyed by declared MIME type.
const EXT_BY_MIME: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
};
const MAX_BYTES = 5 * 1024 * 1024;

// The subset of multer's uploaded-file object we use (avoids depending on the global
// Express.Multer namespace augmentation).
interface UploadedImage {
  buffer: Buffer;
  mimetype: string;
  size: number;
}

// Organizer image upload (org-scoped, EVENT_CREATE — part of event authoring). The file is held in
// memory by multer, validated, then written through the storage seam; we return the public URL the
// caller stores in events.image_url. The object KEY is server-minted (never client-controlled).
@Controller('orgs/:orgId/uploads')
export class UploadsController {
  private readonly log = new Logger(UploadsController.name);

  constructor(@Inject(STORAGE_PROVIDER) private readonly storage: StorageProvider) {}

  @Post('event-image')
  @RequirePermissions(PERMISSIONS.EVENT_CREATE)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_BYTES } }))
  async eventImage(
    @Param('orgId') orgId: string,
    @UploadedFile() file?: UploadedImage,
  ): Promise<{ url: string }> {
    if (!file) throw new BadRequestException('no file uploaded (field "file")');
    const ext = EXT_BY_MIME[file.mimetype];
    if (!ext) throw new BadRequestException('image must be PNG, JPEG, or WebP');
    const key = `events/${orgId}/${randomUUID()}.${ext}`;
    try {
      return await this.storage.put({ key, data: file.buffer, contentType: file.mimetype });
    } catch (err) {
      // Surface the real storage cause to the server logs (Render) but not to the client.
      this.log.error(
        `event-image upload failed (org=${orgId}, key=${key}, ${file.size}B ${file.mimetype})`,
        err instanceof Error ? err.stack : String(err),
      );
      throw new BadGatewayException('could not store the image — check the storage configuration');
    }
  }
}
