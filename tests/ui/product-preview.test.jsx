import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { Vector3 } from 'three';
import { LanguageProvider } from '../../src/context/LanguageContext';
import { STORAGE_KEYS } from '../../src/config';
import Garment3DStage from '../../src/components/custom/Garment3DStage';
import SpinsetEngine from '../../src/components/product/engines/SpinsetEngine';
import ProductMediaViewer from '../../src/components/product/ProductMediaViewer';

// jsdom has no GPU. Keep Fiber's scene reconciler, Three geometry, textures,
// camera and frame subscriptions real. Only replace the canvas host and GPU.
// Use Fiber’s Node entry point for Three so instanceof checks share a single constructor.
vi.mock('three', async () => {
  const { createRequire } = await import('node:module');
  return createRequire(import.meta.url)('three');
});
const stores = new WeakMap();
vi.mock('@react-three/fiber', async (importOriginal) => {
  const fiber = await importOriginal();
  const { useRef, useLayoutEffect } = await import('react');
  fiber.extend(await import('three'));
  function Canvas({ children, camera, onCreated }) {
    const canvas = useRef(null);
    const root = useRef(null);
    const initial = useRef({ camera, onCreated });
    useLayoutEffect(() => {
      const element = canvas.current;
      const sceneRoot = fiber.createRoot(element);
      root.current = sceneRoot;
      sceneRoot.configure({
        gl: {
          domElement: element,
          setClearColor: vi.fn(),
          setPixelRatio: vi.fn(),
          setSize: vi.fn(),
          render: vi.fn(),
        },
        size: { width: 640, height: 640, top: 0, left: 0 },
        dpr: 1,
        frameloop: 'never',
        camera: initial.current.camera,
        onCreated: initial.current.onCreated,
      });
      return () => sceneRoot.unmount();
    }, []);
    useLayoutEffect(() => {
      stores.set(canvas.current, root.current.render(children));
    }, [children]);
    return <canvas ref={canvas} />;
  }
  return { ...fiber, Canvas };
});
// Neither install a WebGL custom element nor fetch GLB assets in jsdom.
vi.mock('@google/model-viewer', () => ({}));

const images = [];
beforeEach(() => {
  vi.stubGlobal(
    'Image',
    class {
      constructor() {
        images.push(this);
      }
    },
  );
  vi.stubGlobal(
    'PointerEvent',
    class extends MouseEvent {
      constructor(type, options) {
        super(type, options);
        this.pointerId = options.pointerId;
      }
    },
  );
});
afterEach(() => {
  images.length = 0;
  localStorage.removeItem(STORAGE_KEYS.language);
  vi.unstubAllGlobals();
  document.documentElement.removeAttribute('lang');
  document.documentElement.removeAttribute('dir');
  document.body.removeAttribute('dir');
});

function preview(props = {}, language = 'en') {
  localStorage.setItem(STORAGE_KEYS.language, language);
  const draw = (values) => (
    <LanguageProvider>
      <Garment3DStage {...values} />
    </LanguageProvider>
  );
  const { container, rerender, unmount } = render(draw(props));
  const canvas = container.querySelector('canvas');
  const { camera, gl, scene, advance } = stores.get(canvas).getState();
  const meshes = () => {
    const result = [];
    scene.traverse((child) => {
      if (child.isMesh) result.push(child);
    });
    return result;
  };
  return {
    canvas,
    camera,
    gl,
    advance,
    meshes,
    update: (values) => rerender(draw(values)),
    unmount,
  };
}

describe('garment concept preview', () => {
  it('builds a top, shorts, or combined kit and applies the active fabric and trim colours', () => {
    const { meshes, gl, update } = preview();
    const garments = () => meshes().filter((mesh) => mesh.geometry.type === 'ExtrudeGeometry');
    expect(screen.getByText('Blank development garment')).toBeVisible();
    expect(screen.getByText(/factory geometry requires approved production files/)).toBeVisible();
    expect(gl.setClearColor).toHaveBeenCalledWith('#090a0c', 1);
    expect(garments()).toHaveLength(1);
    expect(garments()[0].material.color.getHexString()).toBe('1a1a1a');
    expect(meshes().some((mesh) => mesh.geometry.type === 'TorusGeometry')).toBe(true);
    update({ productLabel: 'Training Shorts' });
    expect(garments()).toHaveLength(1);
    expect(meshes().some((mesh) => mesh.geometry.type === 'TorusGeometry')).toBe(false);
    update({ productLabel: 'Shirt and shorts set', baseColor: '#1245ee', accentColor: '#ffe244' });
    expect(screen.getByText('Shirt and shorts set')).toBeVisible();
    expect(garments().map((mesh) => mesh.material.color.getHexString())).toEqual([
      '1245ee',
      '1245ee',
    ]);
    const trims = meshes().filter((mesh) => mesh.geometry.type === 'BoxGeometry');
    expect(trims.map((mesh) => mesh.material.color.getHexString())).toEqual(
      Array(5).fill('ffe244'),
    );
  });
});

const center = new Vector3(0, 0.05, 0);
function capture(stage) {
  stage.setPointerCapture = vi.fn();
  stage.releasePointerCapture = vi.fn();
}

describe('garment camera controls', () => {
  it('moves to each translated preset with one active selection and keeps the design centred', () => {
    const { camera, advance } = preview({ productLabel: 'Match Kit' }, 'ar');
    const toolbar = screen.getByRole('toolbar', { name: 'إعدادات الكاميرا' });
    expect(screen.getByRole('group', { name: 'مسرح ثلاثي الأبعاد المفاهيمي' })).toHaveTextContent(
      'تصميم حي',
    );
    const presets = [
      ['خلف', 0, 0.25, -4.2],
      ['يسار', -4.2, 0.25, 0],
      ['يمين', 4.2, 0.25, 0],
      ['تفاصيل', 1.55, 1.05, 2.5],
      ['أمام', 0, 0.25, 4.2],
    ];
    for (const [name, x, y, z] of presets) {
      const button = within(toolbar).getByRole('button', { name });
      fireEvent.click(button);
      advance(1);
      expect(button).toHaveClass('is-active');
      expect(toolbar.querySelectorAll('.is-active')).toHaveLength(1);
      expect(camera.position.distanceTo(new Vector3(x, y, z))).toBeLessThan(1e-6);
      const forward = center.clone().sub(camera.position).normalize();
      expect(camera.getWorldDirection(new Vector3()).dot(forward)).toBeCloseTo(1);
    }
  });

  it('orbits only during a drag, bounds vertical tilt and stops on lost capture', () => {
    const { canvas, camera, advance, unmount } = preview();
    capture(canvas);
    const move = (clientX, clientY) =>
      fireEvent.pointerMove(canvas, { clientX, clientY, pointerId: 9 });
    move(72, 100);
    advance(1);
    expect(camera.position.x).toBeCloseTo(0);
    const distance = camera.position.distanceTo(center);
    fireEvent.pointerDown(canvas, { pointerId: 9, clientX: 40, clientY: 100 });
    expect(canvas.setPointerCapture).toHaveBeenCalledWith(9);
    move(110, -1000);
    advance(2);
    expect(camera.position.x).toBeLessThan(0);
    expect(camera.position.y).toBeCloseTo(center.y + distance * Math.cos(Math.PI * 0.18));
    move(-30, 2000);
    advance(3);
    expect(camera.position.y).toBeCloseTo(center.y + distance * Math.cos(Math.PI * 0.84));
    expect(camera.position.distanceTo(center)).toBeCloseTo(distance);
    const released = camera.position.clone();
    canvas.releasePointerCapture.mockImplementationOnce(() => {
      throw new Error('Capture lost');
    });
    fireEvent.pointerCancel(canvas, { pointerId: 9 });
    expect(canvas.releasePointerCapture).toHaveBeenCalledWith(9);
    move(200, 110);
    advance(4);
    expect(camera.position.distanceTo(released)).toBeCloseTo(0);
    unmount();
    fireEvent.pointerDown(canvas, { pointerId: 10 });
    expect(canvas.setPointerCapture).toHaveBeenCalledTimes(1);
  });

  it('consumes scroll for bounded zoom and resets zoom on changing the preset', () => {
    const { canvas, camera, advance } = preview();
    expect(fireEvent.wheel(canvas, { deltaY: -3000 })).toBe(false);
    advance(1);
    expect(camera.position.distanceTo(center)).toBeCloseTo(2.3);
    fireEvent.wheel(canvas, { deltaY: 5000 });
    advance(2);
    expect(camera.position.distanceTo(center)).toBeCloseTo(6);
    fireEvent.click(screen.getByRole('button', { name: 'back' }));
    advance(3);
    expect(camera.position.z).toBeCloseTo(-4.2);
  });
});

function artworkContexts() {
  const contexts = [];
  HTMLCanvasElement.prototype.getContext.mockImplementation((type) => {
    if (type !== '2d') return null;
    const ctx = {
      clearRect: vi.fn(),
      stroke: vi.fn(),
      fillText: vi.fn(),
      drawImage: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
    };
    contexts.push(ctx);
    return ctx;
  });
  return contexts;
}
function artworks(meshes) {
  return meshes()
    .filter((mesh) => mesh.geometry.type === 'PlaneGeometry')
    .map((mesh) => mesh.material.map);
}

describe('live garment artwork', () => {
  it('draws opposite faces with bounded labels, updates pattern and disposes superseded canvas maps', () => {
    const contexts = artworkContexts();
    const { meshes, update, unmount } = preview({
      teamName: '01234567890123456789',
      playerName: 'ABCDEF0123456789',
      playerNumber: '123',
      pattern: 'bold-micro',
      accentColor: '#ff8080',
    });
    const [front, back] = contexts;
    expect(front.fillText.mock.calls.map(([text]) => text)).toEqual(['012345678901234567', '12']);
    expect(back.fillText.mock.calls.map(([text]) => text)).toEqual(['ABCDEF01234567', '12']);
    expect(front.strokeStyle).toBe('#ff8080');
    expect(front.lineWidth).toBe(54);
    const originals = artworks(meshes);
    expect(originals).toHaveLength(2);
    const replaced = vi.fn();
    for (const texture of originals) {
      expect(texture.image).toMatchObject({ width: 1024, height: 1024 });
      expect(texture.colorSpace).toBe('srgb');
      texture.addEventListener('dispose', replaced);
    }
    update({ pattern: 'stripe', playerNumber: '' });
    expect(replaced.mock.calls.map(([event]) => event.type)).toContain('dispose');
    expect(contexts[2].stroke.mock.calls.length).toBeLessThan(front.stroke.mock.calls.length);
    expect(contexts[2].lineWidth).toBe(28);
    expect(contexts[2].fillText.mock.calls.map(([text]) => text)).toEqual(['SHABABUNA', '00']);
    expect(contexts[3].fillText.mock.calls.map(([text]) => text)).toEqual(['PLAYER', '00']);
    const current = artworks(meshes);
    expect(current[0]).not.toBe(originals[0]);
    const disposed = vi.fn();
    current[0].addEventListener('dispose', disposed);
    unmount();
    expect(disposed).toHaveBeenCalled();
  });

  it.each([
    [400, 200, 170, 85],
    [200, 400, 85, 170],
    [0, 0, 1, 1],
  ])(
    'centres a %d by %d logo on the front within the print preview',
    (naturalWidth, naturalHeight, width, height) => {
      const contexts = artworkContexts();
      const { meshes } = preview({ logoPreview: 'blob:logo', teamName: 'Club' });
      expect(artworks(meshes)).toHaveLength(1);
      const [logo] = images;
      expect(logo).toMatchObject({ src: 'blob:logo', decoding: 'async' });
      Object.assign(logo, { naturalWidth, naturalHeight });
      act(() => logo.onload());
      expect(contexts[0].drawImage).toHaveBeenCalledWith(logo, 512 - width / 2, 108, width, height);
      expect(contexts[1].drawImage).not.toHaveBeenCalled();
      expect(contexts[0].stroke).not.toHaveBeenCalled();
      expect(artworks(meshes)).toHaveLength(2);
    },
  );

  it('keeps the new design after a stale load and publishes text even if the new logo fails', () => {
    const contexts = artworkContexts();
    const { meshes, update } = preview({ logoPreview: 'blob:old' });
    update({ teamName: 'Revised', logoPreview: 'blob:new' });
    act(() => images[0].onload());
    expect(contexts[0].drawImage).not.toHaveBeenCalled();
    expect(artworks(meshes)).toHaveLength(1);
    act(() => images[1].onerror());
    expect(artworks(meshes)).toHaveLength(2);
    expect(contexts[2].fillText).toHaveBeenCalledWith('Revised', 512, 315);
    expect(contexts[2].drawImage).not.toHaveBeenCalled();
  });

  it('keeps geometry and camera controls available without a 2D context', () => {
    HTMLCanvasElement.prototype.getContext.mockReturnValue(null);
    const { camera, meshes } = preview({ logoPreview: 'blob:unavailable' });
    expect(images).toHaveLength(0);
    expect(artworks(meshes)).toHaveLength(0);
    expect(meshes().some((mesh) => mesh.geometry.type === 'ExtrudeGeometry')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'left' }));
    expect(camera.position.x).toBeLessThan(0);
  });
});

const frames = Array.from({ length: 24 }, (_, i) => '/photos/turn-' + (i + 1) + '.webp');
function media(product = {}, language = 'en', url = '/') {
  localStorage.setItem(STORAGE_KEYS.language, language);
  const draw = (values) => (
    <LanguageProvider>
      <MemoryRouter initialEntries={[url]}>
        <ProductMediaViewer product={values} eager />
      </MemoryRouter>
    </LanguageProvider>
  );
  const { container, rerender } = render(draw(product));
  return { container, update: (values) => rerender(draw(values)) };
}

describe('development spin showcase', () => {
  it('does not present a missing or incomplete set as catalogue photography', () => {
    const { rerender } = render(<SpinsetEngine />);
    expect(screen.getByRole('status')).toHaveTextContent('360 spinset unavailable');
    expect(images).toHaveLength(0);
    rerender(<SpinsetEngine frames={frames.slice(0, 7)} allowDevelopmentFixture />);
    expect(screen.getByRole('alert')).toHaveTextContent('Spinset invalid');
    expect(screen.queryByRole('application')).not.toBeInTheDocument();
  });

  it('labels the explicitly requested fixture and wraps accessible, distinguishable frames', () => {
    media({ name: { en: 'Training top' } }, 'en', '/?devSpin=1');
    const viewer = screen.getByRole('group', { name: 'Training top 360 viewer' });
    expect(viewer).toHaveTextContent('not catalogue photography');
    expect(viewer).toHaveTextContent('1/24');
    const stage = within(viewer).getByRole('application', { name: 'Rotate product view' });
    expect(stage.tabIndex).toBe(0);
    const svg = () => decodeURIComponent(stage.querySelector('img').src);
    expect(svg()).toContain('DEV SPINSET');
    expect(svg()).toContain('01/24');
    expect(fireEvent.keyDown(stage, { key: 'ArrowLeft' })).toBe(false);
    expect(svg()).toContain('24/24');
    expect(viewer).toHaveTextContent('24/24');
    expect(fireEvent.keyDown(stage, { key: 'Enter' })).toBe(true);
    expect(svg()).toContain('24/24');
    fireEvent.keyDown(stage, { key: 'ArrowRight' });
    expect(svg()).toContain('01/24');
  });

  it('localizes the Arabic fixture warning, frame controls and missing media', () => {
    localStorage.setItem(STORAGE_KEYS.language, 'ar');
    const { rerender } = render(
      <LanguageProvider>
        <SpinsetEngine frames={[]} allowDevelopmentFixture />
      </LanguageProvider>,
    );
    expect(screen.getByRole('group', { name: 'عارض 360 لـ المنتج' })).toHaveTextContent(
      'ليست تصوير كتالوج',
    );
    expect(screen.getByRole('application', { name: 'تدوير عرض المنتج' })).toBeVisible();
    rerender(
      <LanguageProvider>
        <SpinsetEngine frames={[]} />
      </LanguageProvider>,
    );
    expect(screen.getByRole('status')).toHaveTextContent('عرض 360 غير متاح');
  });

  it('preloads neighboring photographs across the seam, ignoring jitter and releases after cancel', () => {
    const { unmount } = render(<SpinsetEngine frames={frames} productName="Jersey" />);
    expect(screen.queryByText(/DEVELOPMENT SPINSET/)).not.toBeInTheDocument();
    const stage = screen.getByRole('application');
    capture(stage);
    const frame = () => stage.querySelector('img').getAttribute('src');
    expect(images.map((image) => image.src)).toEqual([frames[0], frames[1], frames[23], frames[2]]);
    expect(images.every((image) => image.decoding === 'async')).toBe(true);
    const move = (clientX) => fireEvent.pointerMove(stage, { pointerId: 3, clientX });
    move(150);
    expect(frame()).toBe(frames[0]);
    fireEvent.pointerDown(stage, { pointerId: 3, clientX: 100 });
    expect(stage.setPointerCapture).toHaveBeenCalledWith(3);
    move(107);
    expect(frame()).toBe(frames[0]);
    move(108);
    expect(frame()).toBe(frames[23]);
    expect(images.slice(-4).map((image) => image.src)).toEqual([
      frames[23],
      frames[0],
      frames[22],
      frames[1],
    ]);
    move(94);
    expect(frame()).toBe(frames[0]);
    stage.releasePointerCapture.mockImplementationOnce(() => {
      throw new Error('Already released');
    });
    fireEvent.pointerCancel(stage, { pointerId: 3 });
    move(76);
    expect(frame()).toBe(frames[0]);
    expect(stage.releasePointerCapture).toHaveBeenCalledWith(3);
    unmount();
    fireEvent.pointerDown(stage, { pointerId: 8 });
    expect(stage.setPointerCapture).toHaveBeenCalledTimes(1);
  });
});

describe('catalogue media controls', () => {
  it('scrubs from the chosen photograph, wraps on long swipes and halts on release', () => {
    media({ id: 'A', spin360: frames, alt: { en: 'Match tee' } });
    const stage = screen.getByRole('group', { name: 'Product views' });
    capture(stage);
    const frame = () =>
      within(stage).getByRole('img', { name: 'Match tee' }).getAttribute('src').split('?')[0];
    const move = (clientX) => fireEvent.pointerMove(stage, { pointerId: 2, clientX });
    fireEvent.click(screen.getByRole('tab', { name: '22' }));
    move(100);
    expect(frame()).toBe(frames[21]);
    fireEvent.pointerDown(stage, { pointerId: 2, clientX: 80 });
    move(48);
    expect(frame()).toBe(frames[1]);
    move(72);
    expect(frame()).toBe(frames[22]);
    expect(screen.getByRole('tab', { selected: true })).toHaveTextContent('23');
    fireEvent.pointerUp(stage, { pointerId: 2 });
    move(112);
    expect(frame()).toBe(frames[22]);
    expect(stage.releasePointerCapture).toHaveBeenCalledWith(2);
  });

  it('allows the next frame to load after a broken still and resets on a new product', () => {
    const { update } = media({ id: 'A', spin360: frames });
    const stage = screen.getByRole('group', { name: 'Product views' });
    fireEvent.error(within(stage).getByRole('img'));
    expect(screen.getByText('Media coming soon')).toBeVisible();
    fireEvent.keyDown(stage, { key: 'ArrowRight' });
    expect(within(stage).getByRole('img').src).toContain(frames[1]);
    update({ id: 'B', spin360: frames.toReversed() });
    expect(within(stage).getByRole('img').src).toContain(frames[23]);
    expect(screen.getByRole('tab', { selected: true })).toHaveTextContent('1');
  });

  it('switches between verified photographs and supplied videos while preserving the selected angle', () => {
    const { container } = media(
      {
        id: 'A',
        image: '/front.webp',
        hoverImage: '/side.webp',
        videos: [null, '/front.mp4', '', '/side.mp4'],
        alt: { ar: 'قميص' },
      },
      'ar',
    );
    const tab = (name) => screen.getByRole('tab', { name });
    fireEvent.click(tab('خلف'));
    fireEvent.click(tab('فيديو'));
    expect(tab('فيديو')).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(screen.getByLabelText('قميص')).toHaveAttribute('controls');
    expect(container.querySelector('video source')).toHaveAttribute('src', '/front.mp4');
    expect(
      within(screen.getByRole('tablist', { name: 'مشاهد الفيديو' })).getAllByRole('tab'),
    ).toHaveLength(2);
    fireEvent.click(tab('02'));
    expect(container.querySelector('video source')).toHaveAttribute('src', '/side.mp4');
    fireEvent.click(tab('الصور'));
    expect(container.querySelector('video')).toBeNull();
    expect(screen.getByRole('img', { name: 'قميص' }).src).toContain('/side.webp');
  });

  it('presents a single supplied video with native controls and no switcher', () => {
    const { container } = media({ videos: ['/game.mp4'] });
    expect(screen.getByText('Verified supplied product video')).toBeVisible();
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
    expect(container.querySelector('video')).toHaveAttribute('preload', 'metadata');
    expect(container.querySelector('video')).toHaveAttribute('playsinline');
    expect(container.querySelector('video source')).toHaveAttribute('src', '/game.mp4');
  });

  it('keeps the supplied photograph available when WebGL is unavailable', async () => {
    HTMLCanvasElement.prototype.getContext.mockReturnValue(null);
    const { container } = media({
      model3d: '/models/shirt.glb',
      image: '/shirt.webp',
      alt: { en: 'Shirt' },
    });
    expect(await screen.findByText(/real-time viewing is unavailable here/)).toBeVisible();
    expect(screen.getByRole('img', { name: 'Shirt' })).toHaveAttribute('loading', 'eager');
    expect(screen.getByRole('img', { name: 'Shirt' }).src).toContain('/shirt.webp');
    expect(container.querySelector('model-viewer')).toBeNull();
  });

  it.each(['webgl', 'experimental-webgl'])(
    'offers the approved interactive model on %s',
    async (context) => {
      HTMLCanvasElement.prototype.getContext.mockImplementation((kind) =>
        kind === context ? {} : null,
      );
      const { container } = media(
        { model3d: '/models/shirt.glb', image: '/shirt.webp', alt: { ar: 'قميص' } },
        'ar',
      );
      await waitFor(() =>
        expect(container.querySelector('model-viewer')).toHaveAttribute('alt', 'قميص'),
      );
      const viewer = container.querySelector('model-viewer');
      expect(viewer).toHaveAttribute('src', '/models/shirt.glb');
      expect(viewer).toHaveAttribute('camera-controls');
      expect(viewer).toHaveAttribute('touch-action', 'pan-y');
      expect(screen.queryByRole('img')).not.toBeInTheDocument();
    },
  );
});

describe('media replacement while the viewer stays open', () => {
  it('preserves a chosen video on unrelated updates and starts the next product at its own first clip', () => {
    const product = { id: 'A', videos: ['/front.mp4', '/side.mp4'] };
    const { container, update } = media(product);
    const clip = () => container.querySelector('video source');
    fireEvent.click(screen.getByRole('tab', { name: '02' }));
    expect(clip()).toHaveAttribute('src', '/side.mp4');
    update({ ...product, alt: { en: 'Training top' }, videos: [...product.videos] });
    expect(clip()).toHaveAttribute('src', '/side.mp4');
    update({ id: 'B', videos: ['/kit.mp4'] });
    expect(clip()).toHaveAttribute('src', '/kit.mp4');
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
    update(product);
    expect(clip()).toHaveAttribute('src', '/front.mp4');
    fireEvent.click(screen.getByRole('tab', { name: '02' }));
    update({ id: 'C', videos: ['/shorts.mp4', '/shorts-back.mp4'] });
    expect(clip()).toHaveAttribute('src', '/shorts.mp4');
    expect(screen.getByRole('tab', { selected: true })).toHaveTextContent('01');
  });
  it('resets a shortened spin sequence without losing the frame on a label change or inheriting a drag', () => {
    const { rerender } = render(<SpinsetEngine frames={frames} />);
    const stage = () => screen.getByRole('application');
    const current = () => stage().querySelector('img');
    fireEvent.keyDown(stage(), { key: 'ArrowLeft' });
    expect(current()).toHaveAttribute('src', frames[23]);
    rerender(<SpinsetEngine frames={[...frames]} productName="New label" />);
    expect(current()).toHaveAttribute('src', frames[23]);
    capture(stage());
    fireEvent.pointerDown(stage(), { clientX: 100, pointerId: 2 });
    rerender(<SpinsetEngine frames={frames.slice(0, 8)} />);
    expect(current()).toHaveAttribute('src', frames[0]);
    expect(screen.getByText('1/8')).toBeVisible();
    fireEvent.pointerMove(stage(), { clientX: 80, pointerId: 2 });
    expect(current()).toHaveAttribute('src', frames[0]);
    fireEvent.keyDown(stage(), { key: 'ArrowLeft' });
    expect(current()).toHaveAttribute('src', frames[7]);
  });
});
