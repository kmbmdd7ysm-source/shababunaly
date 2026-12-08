import type { ReactElement } from 'react';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useLanguage } from '../../context/LanguageContext';
import { useDeviceCapability } from '../../hooks/useDeviceCapability';
import { LOCAL_HERO_MEDIA } from '../../data/localHeroMedia';
import '../../styles/design/phase2-home.css';

const HERO = LOCAL_HERO_MEDIA.home;
const HOME_POSTER = '/media/hero-posters/home.webp';
const HOME_PORTRAIT_POSTER = '/media/hero-posters/home-portrait.webp';
const MOBILE_BREAKPOINT = '(max-width: 899px)';
// The 800×900 center crop covers this viewport range with the same framing,
// given the mobile hero's 76svh height (bounded at 440–700px).
const PORTRAIT_POSTER_QUERY =
  '(max-width: 600px) and (min-height: 650px) and (max-aspect-ratio: 2/3)';
const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';

export default function CinematicHero(): ReactElement {
  const { pick } = useLanguage();
  const capability = useDeviceCapability();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [prefersReducedMotion, setPrefersReducedMotion] = useState(
    () =>
      typeof globalThis.matchMedia === 'function' && globalThis.matchMedia(REDUCED_MOTION).matches,
  );
  const [portraitPoster, setPortraitPoster] = useState(
    () => globalThis.matchMedia?.(PORTRAIT_POSTER_QUERY).matches ?? false,
  );
  const posterSrc = portraitPoster ? HOME_PORTRAIT_POSTER : HOME_POSTER;
  const [videoSrc, setVideoSrc] = useState(() =>
    typeof globalThis.matchMedia === 'function' && globalThis.matchMedia(MOBILE_BREAKPOINT).matches
      ? HERO.mobileVideo
      : HERO.desktopVideo,
  );

  const startPlayback = () => {
    const video = videoRef.current;
    if (!video) return;
    video.muted = true;
    video.defaultMuted = true;
    void video.play().catch(() => undefined);
  };

  useEffect(() => {
    const query = globalThis.matchMedia?.(REDUCED_MOTION);
    if (!query) return undefined;

    const syncReducedMotion = () => setPrefersReducedMotion(query.matches);
    syncReducedMotion();
    query.addEventListener?.('change', syncReducedMotion);
    return () => query.removeEventListener?.('change', syncReducedMotion);
  }, []);

  useEffect(() => {
    const query = globalThis.matchMedia?.(MOBILE_BREAKPOINT);
    if (!query) return undefined;

    const syncSource = () => {
      setVideoSrc(query.matches ? HERO.mobileVideo : HERO.desktopVideo);
    };

    syncSource();
    query.addEventListener?.('change', syncSource);
    return () => query.removeEventListener?.('change', syncSource);
  }, []);

  useEffect(() => {
    const query = globalThis.matchMedia?.(PORTRAIT_POSTER_QUERY);
    if (!query) return undefined;

    const syncPoster = () => setPortraitPoster(query.matches);
    syncPoster();
    query.addEventListener?.('change', syncPoster);
    return () => query.removeEventListener?.('change', syncPoster);
  }, []);

  const shouldPlayVideo = capability !== 'c' && !prefersReducedMotion;

  useEffect(() => {
    if (!shouldPlayVideo) {
      videoRef.current?.pause();
      return undefined;
    }
    startPlayback();

    const retry = () => startPlayback();
    const onVisible = () => {
      if (document.visibilityState === 'visible') startPlayback();
    };

    document.addEventListener('visibilitychange', onVisible);
    globalThis.addEventListener('pointerdown', retry, { once: true });
    globalThis.addEventListener('touchstart', retry, { once: true, passive: true });
    globalThis.addEventListener('keydown', retry, { once: true });

    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      globalThis.removeEventListener('pointerdown', retry);
      globalThis.removeEventListener('touchstart', retry);
      globalThis.removeEventListener('keydown', retry);
    };
  }, [videoSrc, shouldPlayVideo]);

  return (
    <section className="s2-hero" aria-labelledby="s2-home-title">
      <div className="s2-hero__media" aria-hidden="true">
        <img
          className="s2-hero__poster"
          src={posterSrc}
          alt=""
          width={portraitPoster ? 800 : 1600}
          height="900"
          decoding="async"
          fetchPriority="high"
        />
        {shouldPlayVideo ? (
          <video
            key={videoSrc}
            ref={videoRef}
            src={videoSrc}
            muted
            loop
            playsInline
            autoPlay
            controls={false}
            disablePictureInPicture
            preload="auto"
            poster={posterSrc}
            onLoadedMetadata={startPlayback}
            onLoadedData={startPlayback}
            onCanPlay={startPlayback}
          />
        ) : null}
        <span className="s2-hero__scrim" />
      </div>
      <div className="s2-hero__content">
        <p className="s2-hero__eyebrow">
          {pick({ en: 'Shababuna Basketball', ar: 'شبابنا لكرة السلة' })}
        </p>
        <h1 id="s2-home-title">{pick({ en: 'Built for the game.', ar: 'مصنوع للعبة.' })}</h1>
        <p className="s2-hero__description">
          {pick({
            en: 'Basketball footwear, apparel and custom team gear.',
            ar: 'أحذية وملابس كرة سلة وأطقم مخصصة للفرق.',
          })}
        </p>
        <div className="s2-hero__actions">
          <Link to="/shop">{pick({ en: 'Shop now', ar: 'تسوق الآن' })}</Link>
          <Link to="/discover">{pick({ en: 'Discover', ar: 'اكتشف' })}</Link>
        </div>
      </div>
      <a
        className="s2-hero__scroll"
        href="#s2-trending"
        aria-label={pick({ en: 'Explore more', ar: 'اكتشف المزيد' })}
      >
        <span />
      </a>
    </section>
  );
}
