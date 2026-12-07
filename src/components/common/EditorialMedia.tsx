import type { ReactElement } from 'react';
import { useReducedMotion } from '../../hooks/useReducedMotion';

type EditorialMediaProps = {
  desktopMedia?: string | undefined;
  mobileMedia?: string | undefined;
  desktopVideo?: string | undefined;
  mobileVideo?: string | undefined;
  alt?: string | undefined;
  loading?: 'eager' | 'lazy' | undefined;
  playRequested?: boolean | undefined;
};
function videoType(url: string): string {
  return /\.webm($|\?)/i.test(url) ? 'video/webm' : 'video/mp4';
}
export default function EditorialMedia({
  desktopMedia = '',
  mobileMedia,
  desktopVideo,
  mobileVideo,
  alt = '',
  loading = 'lazy',
  playRequested,
}: EditorialMediaProps): ReactElement {
  const reducedMotion = useReducedMotion();
  const hasVideo = Boolean(desktopVideo || mobileVideo);
  const hasStill = Boolean(desktopMedia || mobileMedia);
  const showVideo = playRequested ?? (!reducedMotion || !hasStill);
  if (hasVideo && showVideo) {
    return (
      <video
        muted
        loop
        playsInline
        autoPlay={playRequested ?? !reducedMotion}
        poster={desktopMedia || mobileMedia}
        disablePictureInPicture
        controls={false}
        preload={loading === 'eager' ? 'auto' : 'metadata'}
        aria-hidden={alt ? undefined : true}
      >
        {mobileVideo ? (
          <source media="(max-width: 699px)" src={mobileVideo} type={videoType(mobileVideo)} />
        ) : null}
        {desktopVideo ? <source src={desktopVideo} type={videoType(desktopVideo)} /> : null}
      </video>
    );
  }
  return (
    <picture>
      {mobileMedia ? <source media="(max-width: 699px)" srcSet={mobileMedia} /> : null}
      <img
        src={desktopMedia || mobileMedia}
        alt={alt}
        width="1600"
        height="1067"
        loading={loading}
        decoding="async"
      />
    </picture>
  );
}
