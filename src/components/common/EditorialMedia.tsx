import type { ReactElement } from 'react';
import { useReducedMotion } from '../../hooks/useReducedMotion';

type EditorialMediaProps = {
  desktopMedia?: string | undefined;
  mobileMedia?: string | undefined;
  desktopVideo?: string | undefined;
  mobileVideo?: string | undefined;
  alt?: string | undefined;
  loading?: 'eager' | 'lazy' | undefined;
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
}: EditorialMediaProps): ReactElement {
  const reducedMotion = useReducedMotion();
  if (desktopVideo || mobileVideo) {
    // The self-hosted films have small, approved stills with matching names.
    // Render a still even if autoplay, decoding or a media request is blocked.
    const film = (desktopVideo || mobileVideo)?.match(
      /^\/media\/hero-videos\/([a-z-]+)\.mp4$/,
    )?.[1];
    const poster = film
      ? '/media/hero-posters/' + film.replace(/-(desktop|mobile)$/, '') + '.webp'
      : desktopMedia;
    if (poster && reducedMotion) {
      return (
        <img src={poster} alt={alt} width="1600" height="900" loading={loading} decoding="async" />
      );
    }
    return (
      <video
        key={desktopVideo || mobileVideo}
        poster={poster || undefined}
        muted
        loop
        playsInline
        autoPlay={!reducedMotion}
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
        src={desktopMedia}
        alt={alt}
        width="1600"
        height="1067"
        loading={loading}
        decoding="async"
      />
    </picture>
  );
}
