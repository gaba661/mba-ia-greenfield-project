import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import queueConfig from '../config/queue.config';

/**
 * Shared BullMQ connection for every queue in the app. Queues themselves are
 * registered by the domain modules that produce or consume them.
 */
@Module({
  imports: [
    BullModule.forRootAsync({
      inject: [queueConfig.KEY],
      useFactory: (queue: ConfigType<typeof queueConfig>) => ({
        connection: { host: queue.redisHost, port: queue.redisPort },
        prefix: queue.prefix,
      }),
    }),
  ],
})
export class QueueModule {}
