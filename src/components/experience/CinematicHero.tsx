import type { ReactElement } from 'react';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useEdition } from '../../context/SiteContent';
import { useLanguage } from '../../context/LanguageContext';
import { useDeviceCapability } from '../../hooks/useDeviceCapability';
import { LOCAL_HERO_MEDIA } from '../../data/localHeroMedia';
import '../../styles/design/phase2-home.css';

const HERO = LOCAL_HERO_MEDIA.home;
const HOME_POSTER = '/media/hero-posters/home.webp';
const MOBILE_BREAKPOINT = '(max-width: 899px)';
const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';

export default function CinematicHero(): ReactElement {
  const { pick } = useLanguage();
  const { revision, blocks } = useEdition();
  const hero = blocks.find((b) => b.kind === 'hero' && b.path === '/');
  const [failed, setFailed] = useState<number | null>(null);
  const poster = failed !== revision && hero?.poster;
  const capability = useDeviceCapability();
  const [posterReady, setPosterReady] = useState(false);
  const [videoReady, setVideoReady] = useState(false);
  const [paused, setPaused] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [videoError, setVideoError] = useState(false);
  const handoff = () => {
    document.getElementById('home-opening')?.remove();
    setPosterReady(true);
  };
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [prefersReducedMotion, setPrefersReducedMotion] = useState(
    () =>
      typeof globalThis.matchMedia === 'function' && globalThis.matchMedia(REDUCED_MOTION).matches,
  );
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

  const motionAllowed =
    capability !== 'c' &&
    !prefersReducedMotion &&
    !videoError &&
    (!hero?.poster || Boolean(hero.video));
  const shouldPlayVideo = motionAllowed && videoReady && !paused;

  useEffect(() => {
    if (!motionAllowed || !posterReady) return;
    // Give the still, header and primary actions the first paint and network slot.
    const id = window.setTimeout(() => setVideoReady(true), 1000);
    return () => window.clearTimeout(id);
  }, [motionAllowed, posterReady]);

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
        <picture>
          {!poster && (
            <source media="(max-width: 700px)" srcSet="/media/hero-posters/home-portrait.webp" />
          )}
          <img
            onLoad={handoff}
            onError={() => {
              setFailed(revision);
              handoff();
            }}
            className="s2-hero__poster"
            src={poster || HOME_POSTER}
            alt=""
            width="1600"
            height="900"
            decoding="async"
            fetchPriority="high"
          />
        </picture>
        {motionAllowed && videoReady ? (
          <video
            key={hero?.video || videoSrc}
            ref={videoRef}
            src={hero?.video || videoSrc}
            muted
            loop
            playsInline
            autoPlay={!paused}
            controls={false}
            disablePictureInPicture
            preload="metadata"
            className={playing ? 'is-visible' : ''}
            onPlaying={() => setPlaying(true)}
            onError={() => setVideoError(true)}
            onEmptied={() => setPlaying(false)}
            onCanPlay={() => {
              if (!paused) startPlayback();
            }}
          />
        ) : null}
        <span className="s2-hero__scrim" />
      </div>
      <div className="s2-hero__content">
        <p className="s2-hero__eyebrow">
          {pick({ en: 'Shababuna Basketball', ar: 'شبابنا لكرة السلة' })}
        </p>
        <h1 id="s2-home-title">
          {hero ? pick(hero) : pick({ en: 'Built for the game.', ar: 'مصنوع للعبة.' })}
        </h1>
        <div className="s2-hero__actions">
          <Link to={hero?.link || '/shop'}>{pick({ en: 'Shop now', ar: 'تسوق الآن' })}</Link>
          <Link to="/discover">{pick({ en: 'Discover', ar: 'اكتشف' })}</Link>
        </div>
      </div>
      {motionAllowed && videoReady && (
        <button
          type="button"
          className="s2-hero__motion"
          onClick={() => setPaused(!paused)}
          aria-label={
            paused
              ? pick({ en: 'Play video', ar: 'تشغيل الفيديو' })
              : pick({ en: 'Pause video', ar: 'إيقاف الفيديو مؤقتًا' })
          }
        >
          <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true">
            <path d={paused ? 'M6 3 21 12 6 21Z' : 'M5 4h5v16H5zm9 0h5v16h-5z'} />
          </svg>
        </button>
      )}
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
