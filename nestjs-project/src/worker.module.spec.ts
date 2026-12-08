import { Test } from '@nestjs/testing';
import { VideoMaintenanceProcessor } from './video-processing/video-maintenance.processor';
import { VideoMaintenanceScheduler } from './video-processing/video-maintenance.scheduler';
import { VideoProcessor } from './video-processing/video.processor';
import { WorkerModule } from './worker.module';

describe('WorkerModule', () => {
  it('should compile with the video-processing and video-maintenance processors resolved', async () => {
    const module = await Test.createTestingModule({
      imports: [WorkerModule],
    }).compile();

    expect(module.get(VideoProcessor)).toBeInstanceOf(VideoProcessor);
    expect(module.get(VideoMaintenanceProcessor)).toBeInstanceOf(
      VideoMaintenanceProcessor,
    );
    expect(module.get(VideoMaintenanceScheduler)).toBeInstanceOf(
      VideoMaintenanceScheduler,
    );
    await module.close();
  }, 30000);
});
