import { Link } from 'react-router-dom';
import { useLanguage } from '../../context/LanguageContext';
import '../../styles/design/phase2-shopping-path.css';

type Stage = 'shop' | 'product' | 'bag';

export default function ShoppingPath({ stage }: { stage: Stage }) {
  const { pick } = useLanguage();
  const steps = [
    { stage: 'shop', to: '/shop', label: pick({ en: 'Shop', ar: 'المتجر' }) },
    { stage: 'product', label: pick({ en: 'Product', ar: 'المنتج' }) },
    { stage: 'bag', to: '/cart', label: pick({ en: 'Bag', ar: 'الحقيبة' }) },
  ];
  return (
    <nav className="s2-shopping-path" aria-label={pick({ en: 'Shopping path', ar: 'مسار التسوق' })}>
      <ol>
        {steps.map((step, index) => (
          <li key={step.stage}>
            {step.stage === stage ? (
              <span aria-current="step">
                <span aria-hidden="true" className="s2-shopping-path__number">
                  {index + 1}
                </span>
                {step.label}
              </span>
            ) : step.to ? (
              <Link to={step.to}>
                <span aria-hidden="true" className="s2-shopping-path__number">
                  {index + 1}
                </span>
                {step.label}
              </Link>
            ) : (
              <span aria-disabled="true">
                <span aria-hidden="true" className="s2-shopping-path__number">
                  {index + 1}
                </span>
                {step.label}
              </span>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}
