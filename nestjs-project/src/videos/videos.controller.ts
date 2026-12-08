import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import type { JwtPayload } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Public } from '../auth/decorators/public.decorator';
import { ApiErrorEnvelope } from '../common/openapi/api-error-envelope.dto';
import { CompleteUploadResponseDto } from './dto/complete-upload-response.dto';
import { CompleteUploadDto } from './dto/complete-upload.dto';
import { InitiateUploadResponseDto } from './dto/initiate-upload-response.dto';
import { InitiateUploadDto } from './dto/initiate-upload.dto';
import { PartUrlsResponseDto } from './dto/part-urls-response.dto';
import { RequestPartUrlsDto } from './dto/request-part-urls.dto';
import { UploadedPartsResponseDto } from './dto/uploaded-parts-response.dto';
import { VideoPlaybackResponseDto } from './dto/video-playback-response.dto';
import { ParsePublicIdPipe } from './pipes/parse-public-id.pipe';
import { VideoDeliveryService } from './video-delivery.service';
import { VideoUploadService } from './video-upload.service';

@ApiTags('videos')
@Controller('videos')
export class VideosController {
  constructor(
    private readonly videoUploadService: VideoUploadService,
    private readonly videoDeliveryService: VideoDeliveryService,
  ) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Start a video upload',
    description:
      'Creates the video as a draft (title, unique public id) and opens a multipart upload in the storage. Returns the part contract the client uses to upload the file directly to the storage.',
  })
  @ApiResponse({
    status: 201,
    description: 'Draft created and upload started',
    type: InitiateUploadResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Validation failed',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 422,
    description:
      'UNSUPPORTED_FORMAT (content type not accepted) or UPLOAD_TOO_LARGE (size above the limit)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async initiate(
    @CurrentUser() user: JwtPayload,
    @Body() dto: InitiateUploadDto,
  ): Promise<InitiateUploadResponseDto> {
    return this.videoUploadService.initiate(user.sub, dto);
  }

  @Post(':publicId/upload/part-urls')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth('access-token')
  @ApiParam({
    name: 'publicId',
    description: '11-character public id of the video',
    example: 'dQw4w9WgXcQ',
  })
  @ApiOperation({
    summary: 'Get presigned URLs for upload parts',
    description:
      "Signs a batch of presigned PUT URLs for parts of the owner's draft upload. Call again for later batches or after resuming.",
  })
  @ApiResponse({
    status: 200,
    description: 'Batch of part URLs',
    type: PartUrlsResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Validation failed',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'VIDEO_NOT_FOUND (unknown id, or not the owner)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'VIDEO_NOT_IN_DRAFT (the video is no longer awaiting upload)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 422,
    description: 'INVALID_UPLOAD_PARTS (a part number is outside 1..partCount)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async issuePartUrls(
    @CurrentUser() user: JwtPayload,
    @Param('publicId', ParsePublicIdPipe) publicId: string,
    @Body() dto: RequestPartUrlsDto,
  ): Promise<PartUrlsResponseDto> {
    return this.videoUploadService.issuePartUrls(
      user.sub,
      publicId,
      dto.partNumbers,
    );
  }

  @Get(':publicId/upload/parts')
  @ApiBearerAuth('access-token')
  @ApiParam({
    name: 'publicId',
    description: '11-character public id of the video',
    example: 'dQw4w9WgXcQ',
  })
  @ApiOperation({
    summary: 'List uploaded parts',
    description:
      "Lists the parts the storage already holds for the owner's draft upload, so an interrupted upload can resume.",
  })
  @ApiResponse({
    status: 200,
    description: 'Parts already uploaded',
    type: UploadedPartsResponseDto,
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'VIDEO_NOT_FOUND (unknown id, or not the owner)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description:
      'VIDEO_NOT_IN_DRAFT (no longer awaiting upload) or UPLOAD_EXPIRED (the storage no longer knows the upload; the video is marked failed)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async listUploadedParts(
    @CurrentUser() user: JwtPayload,
    @Param('publicId', ParsePublicIdPipe) publicId: string,
  ): Promise<UploadedPartsResponseDto> {
    return this.videoUploadService.listUploadedParts(user.sub, publicId);
  }

  @Post(':publicId/upload/complete')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiBearerAuth('access-token')
  @ApiParam({
    name: 'publicId',
    description: '11-character public id of the video',
    example: 'dQw4w9WgXcQ',
  })
  @ApiOperation({
    summary: 'Complete a video upload',
    description:
      "Completes the owner's multipart upload, checks that the stored size matches the declared size and queues the video for processing.",
  })
  @ApiResponse({
    status: 202,
    description: 'Upload completed; the video is being processed',
    type: CompleteUploadResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Validation failed',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'VIDEO_NOT_FOUND (unknown id, or not the owner)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description:
      'VIDEO_NOT_IN_DRAFT (no longer awaiting upload, including a repeated complete) or UPLOAD_EXPIRED (the storage no longer knows the upload; the video is marked failed)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 422,
    description:
      'INVALID_UPLOAD_PARTS (the list does not cover 1..partCount once each, or the storage rejects it; the video stays draft) or UPLOAD_SIZE_MISMATCH (stored size differs from the declared size; the video is marked failed)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async complete(
    @CurrentUser() user: JwtPayload,
    @Param('publicId', ParsePublicIdPipe) publicId: string,
    @Body() dto: CompleteUploadDto,
  ): Promise<CompleteUploadResponseDto> {
    return this.videoUploadService.complete(user.sub, publicId, dto.parts);
  }

  @Delete(':publicId/upload')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiBearerAuth('access-token')
  @ApiParam({
    name: 'publicId',
    description: '11-character public id of the video',
    example: 'dQw4w9WgXcQ',
  })
  @ApiOperation({
    summary: 'Abort a video upload',
    description:
      "Aborts the owner's in-progress upload: the multipart upload is discarded in the storage and the draft is marked failed (UPLOAD_ABORTED). The video record is kept.",
  })
  @ApiResponse({ status: 204, description: 'Upload aborted' })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'VIDEO_NOT_FOUND (unknown id, or not the owner)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description:
      'VIDEO_NOT_IN_DRAFT (no longer awaiting upload, including a repeated abort)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async abort(
    @CurrentUser() user: JwtPayload,
    @Param('publicId', ParsePublicIdPipe) publicId: string,
  ): Promise<void> {
    await this.videoUploadService.abort(user.sub, publicId);
  }

  @Get(':publicId')
  @Public()
  @ApiParam({
    name: 'publicId',
    description: '11-character public id of the video',
    example: 'dQw4w9WgXcQ',
  })
  @ApiOperation({
    summary: 'Get a video for playback',
    description:
      'Public unique URL of a ready video: title, metadata and presigned URLs to stream it (Range requests), download it and show its thumbnail. The three URLs expire at urlsExpireAt; call again to get fresh ones.',
  })
  @ApiResponse({
    status: 200,
    description: 'Ready video with playback URLs',
    type: VideoPlaybackResponseDto,
  })
  @ApiResponse({
    status: 404,
    description:
      'VIDEO_NOT_FOUND (unknown or malformed id, or the video is not ready)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async getPlayable(
    @Param('publicId', ParsePublicIdPipe) publicId: string,
  ): Promise<VideoPlaybackResponseDto> {
    return this.videoDeliveryService.getPlayable(publicId);
  }
}
