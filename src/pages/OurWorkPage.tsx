import type { ReactElement } from 'react';
import { Link } from 'react-router-dom';
import Seo from '../components/common/Seo';
import SmartImage from '../components/common/SmartImage';
import EditorialMedia from '../components/common/EditorialMedia';
import { useLanguage } from '../context/LanguageContext';
import { LOCAL_HERO_MEDIA } from '../data/localHeroMedia';
import { EDITORIAL as E } from '../data/editorialAssets.ts';
import { SHABABUNA_MEDIA } from '../data/shababunaMedia';
import '../styles/teams-stories.css';

const stories = [
  {
    image: SHABABUNA_MEDIA.images.sadiCustom,
    category: { en: 'Team identity', ar: 'هوية الفريق' },
    title: { en: 'Design your team kit.', ar: 'صمّم طقم فريقك.' },
    copy: {
      en: 'Choose colors, player names and numbers for your uniforms.',
      ar: 'اختر الألوان وأسماء اللاعبين وأرقامهم على الأطقم.',
    },
    to: '/customize',
  },
  {
    image: E.curryHeroBall,
    category: { en: 'Performance', ar: 'الأداء' },
    title: { en: 'Shop basketball by how you play.', ar: 'تسوق كرة السلة حسب طريقة لعبك.' },
    copy: {
      en: 'Compare shoes by position, court surface and budget.',
      ar: 'قارن الأحذية حسب مركزك ونوع الملعب وميزانيتك.',
    },
    to: '/basketball/shoe-finder',
  },
  {
    image: E.lameloChairB,
    category: { en: 'Programs', ar: 'البرامج' },
    title: { en: 'Club orders.', ar: 'طلبات الأندية.' },
    copy: {
      en: 'Uniforms, training, equipment and club supply organized as one basketball project.',
      ar: 'أطقم وتدريب ومعدات وتجهيز النادي ضمن مشروع كرة سلة واحد.',
    },
    to: '/teams-wholesale',
  },
  {
    image: E.lebronCrown,
    category: { en: 'Culture', ar: 'الثقافة' },
    title: { en: 'Beyond the forty minutes.', ar: 'أبعد من الأربعين دقيقة.' },
    copy: {
      en: 'Travel, recovery and off-court products around the everyday life of basketball.',
      ar: 'السفر والاستشفاء ومنتجات خارج الملعب حول الحياة اليومية لكرة السلة.',
    },
    to: '/discover',
  },
];

export default function OurWorkPage(): ReactElement {
  const { pick } = useLanguage();
  return (
    <>
      <Seo
        title={pick({ en: 'Stories | Shababuna', ar: 'القصص | شبابنا' })}
        description={pick({
          en: 'Basketball stories, product intelligence, custom teamwear and Shababuna projects.',
          ar: 'قصص كرة السلة ومعلومات المنتجات وأطقم الفرق المخصصة ومشاريع شبابنا.',
        })}
        path="/stories"
      />
      <div className="story-page">
        <header className="story-hero">
          <div className="story-hero-copy">
            <p className="cc-eyebrow">{pick({ en: 'Stories / Discover', ar: 'القصص / اكتشف' })}</p>
            <h1>{pick({ en: 'Basketball, seen closer.', ar: 'كرة السلة عن قرب.' })}</h1>
            <p>
              {pick({
                en: 'Explore team kits, basketball shoes and life off the court.',
                ar: 'اكتشف أطقم الفرق وأحذية كرة السلة والحياة خارج الملعب.',
              })}
            </p>
          </div>
          <div className="story-hero-media">
            <EditorialMedia
              desktopVideo={LOCAL_HERO_MEDIA.stories.desktopVideo}
              mobileVideo={LOCAL_HERO_MEDIA.stories.mobileVideo}
              loading="eager"
            />
          </div>
        </header>

        <section className="story-grid" aria-label={pick({ en: 'Stories', ar: 'القصص' })}>
          {stories.map((story) => (
            <Link className="story-card" to={story.to} key={story.title.en}>
              <div className="story-card-media">
                <SmartImage src={story.image} alt="" width={1000} height={1250} />
              </div>
              <div className="story-card-meta">
                <span>{pick(story.category)}</span>
              </div>
              <h2>{pick(story.title)}</h2>
              <p>{pick(story.copy)}</p>
            </Link>
          ))}
        </section>

        <section className="story-cta">
          <p className="cc-eyebrow">{pick({ en: 'Build with us', ar: 'ابنِ معنا' })}</p>
          <h2>{pick({ en: 'Make the next story yours.', ar: 'خلّي القصة القادمة قصتك.' })}</h2>
          <div className="cc-actions">
            <Link className="gw-btn gw-btn--primary" to="/customize">
              {pick({ en: 'Start customizing', ar: 'ابدأ التصميم' })}
            </Link>
            <Link className="gw-btn gw-btn--ghost" to="/teams-wholesale">
              {pick({ en: 'Outfit a team', ar: 'جهّز فريقًا' })}
            </Link>
          </div>
        </section>
      </div>
    </>
  );
}
