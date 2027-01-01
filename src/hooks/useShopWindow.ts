import { useLocation, useNavigate } from 'react-router-dom';
import { rotationId } from '../utils/productRotation';

const batch = 12;

export function useShopWindow() {
  const location = useLocation();
  const navigate = useNavigate();
  const state = location.state as {
    browseKey?: string;
    browseLimit?: number;
    rotationId?: number;
  } | null;
  const visit = state?.browseKey ?? location.key;
  const limit = state?.rotationId === rotationId ? (state.browseLimit ?? batch) : batch;

  // Keep the expanded selection in this history entry, out of shared URLs.
  function loadMore() {
    const { pathname, search, hash } = location;
    navigate(
      { pathname, search, hash },
      {
        replace: true,
        state: { ...state, browseKey: visit, rotationId, browseLimit: limit + batch },
      },
    );
  }
  return { visit, limit, loadMore };
}
