import { useCart, type CartItem } from '../../context/CartContext';
import { useCommerce } from '../../context/CommerceContext';
import { useLanguage } from '../../context/LanguageContext';
import '../../styles/cart-review.css';

export default function CartReview({ item }: { item: CartItem }) {
  const { acceptOffer } = useCart();
  const { format } = useCommerce();
  const { lang, pick } = useLanguage();
  if (!item.unavailable) return null;
  const offer = item.offer;
  return (
    <div className="cart-review" role="status">
      {offer ? (
        <>
          {pick({
            en: 'This offer has changed. Review the new terms.',
            ar: 'تغيّر العرض. راجع التفاصيل الجديدة.',
          })}
          <strong>
            <bdi>
              {format(offer.price, lang)} × {offer.quantity}
            </bdi>{' '}
            ·{' '}
            {offer.preorder
              ? pick({ en: 'Reservation', ar: 'حجز' })
              : pick({ en: 'In stock', ar: 'متوفر' })}
          </strong>
          <button type="button" onClick={() => acceptOffer(item)}>
            {pick({ en: 'Accept changes', ar: 'قبول التغييرات' })}
          </button>
        </>
      ) : (
        pick({
          en: 'This option is no longer available. Remove it to continue.',
          ar: 'هذا الخيار لم يعد متوفراً. احذفه للمتابعة.',
        })
      )}
    </div>
  );
}
