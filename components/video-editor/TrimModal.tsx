import React from 'react';
import VideoEditModal from './VideoEditModal';
import { VideoFile } from '@/lib/VideoEditorContext';

type TrimModalProps = {
  video: VideoFile;
  onClose: () => void;
};

export default function TrimModal({ video, onClose }: TrimModalProps) {
  return <VideoEditModal video={video} onClose={onClose} initialTab="trim" />;
}
