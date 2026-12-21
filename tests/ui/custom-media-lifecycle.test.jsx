import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LanguageProvider } from '../../src/context/LanguageContext';
import { STORAGE_KEYS } from '../../src/config';
import { EDITORIAL } from '../../src/data/editorialAssets';
import Spin360Engine from '../../src/components/product/engines/Spin360Engine';
import CustomizePage from '../../src/pages/CustomizePage';
import AdvancedCustomizePage from '../../src/pages/AdvancedCustomizePage';
import CustomProductShowcase from '../../src/components/custom/CustomProductShowcase';
import CustomJerseyShowcase from '../../src/components/custom/CustomJerseyShowcase';
import Garment3DStage from '../../src/components/custom/Garment3DStage';

vi.mock('../../src/services/supabase', () => ({ getSupabase: async () => null }));
vi.mock('../../src/context/AuthContext', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('../../src/context/CatalogContext', () => ({ useCatalog: () => ({ capabilities: {} }) }));

// Use the same Three entry point as Fiber, with the real scene and texture lifecycle.
// jsdom supplies the host canvas, while rendering to a GPU is disabled.
vi.mock('three', async () => {
  const { createRequire } = await import('node:module');
  return createRequire(import.meta.url)('three');
});
const scenes = new WeakMap();
vi.mock('@react-three/fiber', async (original) => {
  const fiber = await original();
  const { useLayoutEffect, useRef } = await import('react');
  fiber.extend(await import('three'));
  function Canvas({ camera, children, onCreated }) {
    const node = useRef(null);
    const root = useRef(null);
    const initial = useRef({ camera, onCreated });
    useLayoutEffect(() => {
      const element = node.current;
      const host = fiber.createRoot(element);
      host.configure({
        ...initial.current,
        gl: {
          domElement: element,
          render() {},
          setSize() {},
          setPixelRatio() {},
          setClearColor() {},
        },
        size: { width: 640, height: 640, top: 0, left: 0 },
        frameloop: 'never',
      });
      root.current = host;
      return () => host.unmount();
    }, []);
    useLayoutEffect(() => {
      scenes.set(node.current, root.current.render(children).getState().scene);
    }, [children]);
    return <canvas ref={node} />;
  }
  return { ...fiber, Canvas };
});

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.removeItem(STORAGE_KEYS.language);
  document.documentElement.removeAttribute('lang');
  document.documentElement.removeAttribute('dir');
  document.body.removeAttribute('dir');
});

const button = (name) => screen.getByRole('button', { name });
const click = (name) => fireEvent.click(button(name));
const field = (name) => screen.getByLabelText(name);

const reducedMotion = () =>
  vi.stubGlobal('matchMedia', (media) => ({
    media,
    matches: true,
    addEventListener() {},
    removeEventListener() {},
  }));

it('keeps a valid roster when a file read is interrupted and accepts a corrected import', async () => {
  reducedMotion();
  render(
    <MemoryRouter initialEntries={['/customize/advanced?type=game-set']}>
      <LanguageProvider>
        <AdvancedCustomizePage />
      </LanguageProvider>
    </MemoryRouter>,
  );
  click(/Roster$/);
  const upload = (file) =>
    fireEvent.change(field('Import CSV/XLSX'), { target: { files: [file] } });

  // jsdom lacks Blob.text. Support a cancelled read using the browser FileReader event.
  function rosterFile(name, csv, abort = false) {
    const file = new File([csv], name, { type: 'text/csv' });
    file.text = () =>
      new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onabort = reader.onerror = reject;
        reader.onload = () => resolve(reader.result);
        reader.readAsText(file);
        if (abort) reader.abort();
      });
    return file;
  }

  const initial = 'Player name,Number,Size\nLeila,07,S';
  upload(rosterFile('original.csv', initial));
  await screen.findByDisplayValue('Leila');
  expect(field('Player number 1')).toHaveValue('07');
  const revision = 'Player name,Print name,Number,Jersey size,Shorts size\nNoor,Nur,04,S,M';
  upload(rosterFile('draft.csv', revision, true));
  await screen.findByText('Choose a valid CSV or XLSX roster file.');
  expect(field('Player name 1')).toHaveValue('Leila');
  expect(field('Player number 1')).toHaveValue('07');
  expect(button('Continue to Review')).toBeEnabled();
  upload(rosterFile('final.csv', revision));
  await screen.findByDisplayValue('Noor');
  expect(field('Print name 1')).toHaveValue('NUR');
  expect(field('Player number 1')).toHaveValue('04');
  expect(field('Shorts size 1')).toHaveValue('M');
  expect(screen.queryByText('Choose a valid CSV or XLSX roster file.')).toBeNull();
  click('Continue to Review');
  expect(screen.getByText('Digital production preflight passed')).toBeVisible();
});

it('keeps the replacement crest when a superseded image fails after the new artwork is ready', () => {
  const images = [];
  vi.stubGlobal(
    'Image',
    class {
      naturalWidth = 340;
      naturalHeight = 170;
      constructor() {
        images.push(this);
      }
    },
  );
  const draw = vi.fn();
  HTMLCanvasElement.prototype.getContext.mockImplementation(() => ({
    clearRect() {},
    fillText() {},
    drawImage: draw,
  }));
  const kit = (name) => (
    <Garment3DStage productLabel="Training kit" teamName={name} logoPreview={'blob:' + name} />
  );
  const { container, rerender } = render(kit('first'));
  const scene = scenes.get(container.querySelector('canvas'));
  const front = () => {
    const planes = [];
    scene.traverse((node) => {
      if (node.geometry?.type === 'PlaneGeometry' && node.position.z > 0)
        planes.push(node.material.map);
    });
    return planes;
  };
  expect(front()).toHaveLength(0);
  rerender(kit('second'));
  expect(images.map((image) => image.src)).toEqual(['blob:first', 'blob:second']);
  act(() => images[1].onload());
  expect(front()).toHaveLength(1);
  const texture = front()[0];
  const disposed = vi.fn();
  texture.addEventListener('dispose', disposed);
  act(() => images[0].onerror());
  expect(front()[0]).toBe(texture);
  expect(disposed).not.toHaveBeenCalled();
  expect(draw).toHaveBeenCalledExactlyOnceWith(images[1], 427, 108, 170, 85);
  click('back');
  expect(button('back')).toHaveClass('is-active');
});

it('prevents duplicate submissions while a complete custom request awaits acknowledgement', async () => {
  reducedMotion();
  const reply = Promise.withResolvers();
  const post = vi.fn(() => reply.promise);
  vi.stubGlobal('fetch', post);
  render(
    <MemoryRouter>
      <LanguageProvider>
        <CustomizePage />
      </LanguageProvider>
    </MemoryRouter>,
  );
  for (const [name, value] of [
    ['Full name', 'Noor'],
    ['Email', 'buyer@example.invalid'],
    ['Team / Organization', 'Club'],
  ])
    fireEvent.change(field(name), { target: { value } });
  const send = button('Send complete request');
  const form = send.form;
  expect(form.checkValidity()).toBe(true);
  fireEvent.click(send);
  await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
  expect(send).toBeDisabled();
  act(() => form.requestSubmit());
  await act(async () =>
    reply.resolve(Response.json({ quote: { id: 'internal', quote_number: 'Q-77' } })),
  );
  expect(await screen.findByText(/Request Q-77 received/)).toBeVisible();
  expect(post).toHaveBeenCalledTimes(1);
  expect(post.mock.calls[0][0]).toBe('/api/public-quote-request');
  expect(button('Send complete request')).toBeEnabled();
});

const pick = (value) => value.en;
it('keeps an empty spin sequence inert and allows selection after the photographs arrive', () => {
  vi.stubGlobal('PointerEvent', MouseEvent);
  const select = vi.fn();
  const view = (frames) => (
    <Spin360Engine
      frames={frames}
      index={0}
      setIndex={select}
      alt="Club kit"
      pick={pick}
      listId="kit"
      onKeyDown={vi.fn()}
    />
  );
  const { rerender } = render(view([]));
  expect(screen.getByText('Concept presentation')).toBeVisible();
  expect(screen.queryByRole('tab')).toBeNull();
  const stage = screen.getByRole('group', { name: 'Product views' });
  fireEvent.pointerDown(stage, { clientX: 80 });
  fireEvent.pointerMove(stage, { clientX: 20 });
  fireEvent.pointerUp(stage);
  expect(select).not.toHaveBeenCalled();
  const frames = Array.from({ length: 24 }, (_, i) => '/kit/angle-' + i + '.webp');
  rerender(view(frames));
  expect(screen.queryByText('Concept presentation')).toBeNull();
  expect(screen.getByRole('img', { name: 'Club kit' }).src).toContain(frames[0]);
  fireEvent.click(screen.getByRole('tab', { name: '24' }));
  expect(select).toHaveBeenCalledExactlyOnceWith(23);
});

const colors = { bodyColor: '#0B3D91', trimColor: '#F4C542' };
const player = { teamName: 'Club', playerName: 'Noor', playerNumber: '07' };

it('shows Arabic defaults for a product without stage media, then restores the jersey identity', () => {
  localStorage.setItem(STORAGE_KEYS.language, 'ar');
  const view = (props) => (
    <LanguageProvider>
      <CustomProductShowcase {...player} {...props} />
    </LanguageProvider>
  );
  const { rerender } = render(
    view({
      productType: 'warmup-jacket',
      label: 'سترة',
      teamName: '',
      bodyColor: '',
      trimColor: '#331122',
    }),
  );
  const jacket = field('سترة');
  expect(jacket.querySelector('img')).toHaveAttribute('src', EDITORIAL.shanghaiPlayers);
  expect(jacket).toHaveTextContent('شبابنا');
  expect(jacket).not.toHaveTextContent('Noor');
  expect(jacket).not.toHaveTextContent('07');
  expect(field('لون القماش black')).toHaveAttribute('data-color', 'black');
  expect(field('لون الحواف black')).toHaveAttribute('data-color', 'black');
  rerender(view({ ...colors, productType: 'game-jersey', label: 'قميص' }));
  const jersey = field('قميص');
  expect(jersey.querySelector('img')).toHaveAttribute('src', EDITORIAL.lebronUsa);
  expect(jersey).toHaveTextContent('Noor');
  expect(jersey).toHaveTextContent('07');
  expect(field('لون القماش royal')).toHaveAttribute('data-color', 'royal');
  expect(field('لون الحواف gold')).toHaveAttribute('data-color', 'gold');
});

describe('Jersey model lifecycle', () => {
  afterEach(() => {
    vi.doUnmock('@google/model-viewer');
    vi.resetModules();
  });

  it('replaces an unavailable preview with the supplied model, then drops it when withdrawn', async () => {
    vi.doMock('@google/model-viewer', () => ({}));
    const { default: Engine } =
      await import('../../src/components/product/engines/Realtime3DEngine');
    const view = (props) => <Engine {...props} pick={pick} />;
    HTMLCanvasElement.prototype.getContext.mockReturnValue(null);
    const { container, rerender } = render(view({ model: '/models/first.glb' }));
    expect(screen.getByText('Concept presentation')).toBeVisible();
    expect(container.querySelector('model-viewer, img')).toBeNull();
    expect(container).not.toHaveTextContent('showing verified photograph');
    rerender(view({ model: '/models/first.glb', fallbackSrc: '/images/catalog/concept.svg' }));
    expect(screen.getByText('Concept presentation')).toBeVisible();
    expect(container).not.toHaveTextContent('showing verified photograph');
    rerender(view({ model: '/models/first.glb', fallbackSrc: '/kit/official.webp' }));
    expect(container).toHaveTextContent('showing verified photograph');
    HTMLCanvasElement.prototype.getContext.mockReturnValue({});
    rerender(view({ model: '/models/revised.glb' }));
    const model = container.querySelector('model-viewer');
    expect(model).toHaveAttribute('src', '/models/revised.glb');
    expect(model).toHaveAttribute('camera-controls');
    rerender(view({ fallbackSrc: '/kit/photo.webp', alt: 'Revised kit' }));
    expect(model).not.toBeInTheDocument();
    const photo = screen.getByRole('img', { name: 'Revised kit' });
    expect(photo.src).toContain('/kit/photo.webp');
    expect(photo).toHaveAttribute('loading', 'lazy');
  });

  it.each(['available', 'unavailable'])(
    'leaves a new jersey unopened when the previous viewer becomes %s after navigation',
    async (state) => {
      const loader = vi.fn(() => {
        if (state === 'unavailable') throw new Error('Preview package unavailable');
        return {};
      });
      vi.doMock('@google/model-viewer', loader);
      const { unmount } = render(<CustomJerseyShowcase {...player} {...colors} />);
      click('Open 3D preview');
      expect(screen.getByRole('status')).toHaveTextContent('Loading 3D jersey');
      unmount();
      const { container } = render(
        <CustomJerseyShowcase {...player} {...colors} teamName="New team" />,
      );
      await act(async () => vi.dynamicImportSettled());
      expect(loader).toHaveBeenCalledTimes(1);
      expect(container.querySelector('model-viewer')).toBeNull();
      expect(screen.getByText('New team')).toBeVisible();
      expect(button('Open 3D preview')).toBeEnabled();
      expect(screen.queryByRole('status')).toBeNull();
    },
  );

  it('applies colours chosen during the model fallback when the customer retries', async () => {
    vi.doMock('@google/model-viewer', () => ({}));
    const jersey = (bodyColor) => (
      <CustomJerseyShowcase {...player} {...colors} bodyColor={bodyColor} />
    );
    const { container, rerender } = render(jersey('#ffffff'));
    const open = async () => {
      click('Open 3D preview');
      await act(async () => vi.dynamicImportSettled());
      return container.querySelector('model-viewer');
    };
    const original = await open();
    fireEvent.error(original);
    expect(original).not.toBeInTheDocument();
    rerender(jersey('#d71920'));
    expect(screen.getByRole('status')).toHaveTextContent('3D preview is unavailable');
    expect(container.firstElementChild).toHaveAttribute('data-body-color', 'red');
    click('Try again');
    const replacement = await open();
    const apply = vi.fn();
    replacement.model = { materials: [{ pbrMetallicRoughness: { setBaseColorFactor: apply } }] };
    fireEvent.load(replacement);
    expect(apply).toHaveBeenCalledWith('#d71920');
    expect(screen.queryByRole('status')).toBeNull();
  });
});
