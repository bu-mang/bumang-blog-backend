import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from 'src/auth/auth.module';
import { AppearanceController } from './appearance.controller';
import { AppearanceService } from './appearance.service';
import { AppearanceEntity } from './entities/appearance.entity';

@Module({
  imports: [TypeOrmModule.forFeature([AppearanceEntity]), AuthModule],
  controllers: [AppearanceController],
  providers: [AppearanceService],
})
export class AppearanceModule {}
