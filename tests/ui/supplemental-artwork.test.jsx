import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { LanguageProvider } from '../../src/context/LanguageContext';
import { STORAGE_KEYS } from '../../src/config';
import PrivateArtwork, { usePrivateTransfer } from '../../src/components/custom/PrivateArtwork';
import { artworkTypes, photoTypes } from '../../src/services/privateUploads';

const file = (name, bytes = 12) => new File([new Uint8Array(bytes)], name);
const select = (picker, ...files) => fireEvent.change(picker, { target: { files } });
const dropZone = () => screen.getByRole('button', { name: /Artwork/ });
const picker = () => screen.getByLabelText('Artwork');
const drop = (...files) => fireEvent.drop(dropZone(), { dataTransfer: { files } });
const decode = vi.fn();
const revoke = vi.fn();
const draw = vi.fn();
const dataUrl = 'data:image/webp;base64,cHJldmlldw==';
const onChange = vi.fn();
const preparing = vi.fn();
function Form({ multiple = true, busy = false, initial = [] }) {
  const [files, setFiles] = useState(initial);
  return (
    <LanguageProvider>
      <PrivateArtwork
        label="Artwork"
        files={files}
        multiple={multiple}
        busy={busy}
        onPreparing={preparing}
        onChange={(items, preview) => {
          onChange(items, preview);
          setFiles(items);
        }}
      />
    </LanguageProvider>
  );
}
beforeEach(() => {
  decode.mockResolvedValue(undefined);
  vi.stubGlobal(
    'Image',
    class {
      naturalWidth = 2400;
      naturalHeight = 1600;
      decode = decode;
    },
  );
  vi.stubGlobal(
    'URL',
    class extends URL {
      static createObjectURL = vi.fn(() => 'blob:fixture');
      static revokeObjectURL = revoke;
    },
  );
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => ({
    drawImage: draw,
  }));
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(function () {
    expect(this.width).toBe(480);
    expect(this.height).toBe(320);
    return dataUrl;
  });
});
afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Private artwork selection', () => {
  it('accepts a dropped photo and document, replaces one file and removes the other without re-reading previews', async () => {
    render(<Form />);
    expect(picker()).toHaveAttribute('accept', artworkTypes);
    fireEvent.dragOver(dropZone());
    expect(dropZone()).toHaveClass('is-over');
    fireEvent.dragLeave(dropZone());
    expect(dropZone()).not.toHaveClass('is-over');
    const photo = file('team.JPG');
    const documentFile = file('roster.csv');
    drop(photo, documentFile);
    expect(await screen.findByText('roster.csv')).toBeVisible();
    expect(onChange).toHaveBeenCalledWith([photo, documentFile], {
      url: dataUrl,
      width: 2400,
      height: 1600,
    });
    await waitFor(() =>
      expect(document.querySelector('img.sh-private-thumb')).toHaveAttribute('src', dataUrl),
    );
    expect(draw).toHaveBeenCalledTimes(1);
    expect(revoke).toHaveBeenCalledWith('blob:fixture');
    expect(preparing.mock.calls).toEqual([[true], [false]]);
    fireEvent.click(screen.getAllByRole('button', { name: 'Replace' })[1]);
    select(picker(), file('new.pdf'));
    expect(await screen.findByText('new.pdf')).toBeVisible();
    expect(screen.queryByText('roster.csv')).not.toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'Remove' })[0]);
    expect(onChange).toHaveBeenLastCalledWith(
      [expect.objectContaining({ name: 'new.pdf' })],
      undefined,
    );
    expect(screen.queryByText('team.JPG')).not.toBeInTheDocument();
    expect(document.querySelector('img.sh-private-thumb')).toBeNull();
  });

  it('allows a single camera photo and rejects multiple picks, documents and undecodable photos', async () => {
    render(<Form multiple={false} />);
    expect(picker()).toHaveAttribute('accept', photoTypes);
    expect(picker()).not.toHaveAttribute('multiple');
    const camera = screen.getByLabelText('Take a photo');
    expect(camera).toHaveAttribute('capture', 'environment');
    select(picker(), file('a.jpg'), file('b.jpg'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Choose one photo.');
    select(picker(), file('private.pdf'));
    expect(screen.getByRole('alert')).toHaveTextContent('Cannot open this file.');
    decode.mockRejectedValueOnce(new Error('unsupported'));
    await act(async () => {
      select(camera, file('old.HEIC'));
    });
    expect(screen.getByRole('alert')).toHaveTextContent('Cannot open this file.');
    expect(onChange).not.toHaveBeenCalled();
    select(camera, file('fresh.png'));
    expect(await screen.findByText('fresh.png')).toBeVisible();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('keeps a small unsupported HEIC for quarantine only and rejects a larger one', async () => {
    decode.mockRejectedValue(new Error('no local decoder'));
    render(<Form />);
    const photo = file('photo.heif');
    select(picker(), photo);
    expect(await screen.findByText('photo.heif')).toBeVisible();
    expect(onChange).toHaveBeenCalledWith([photo], undefined);
    expect(document.querySelector('img.sh-private-thumb')).toBeNull();
    select(picker(), file('large.heic', 2097153));
    expect(await screen.findByRole('alert')).toHaveTextContent('Cannot open');
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(revoke).toHaveBeenCalledTimes(2);
  });

  it('enforces document, combined byte and file count limits before replacing anything', async () => {
    render(<Form initial={[file('existing.pdf')]} />);
    select(picker(), file('large.pdf', 2097153));
    expect(await screen.findByRole('alert')).toHaveTextContent('Choose smaller files.');
    select(picker(), file('a.pdf', 1500000), file('b.pdf', 1500000));
    expect(screen.getByRole('alert')).toHaveTextContent('Choose smaller files.');
    select(picker(), ...Array.from({ length: 5 }, (_, i) => file(i + '.csv')));
    expect(screen.getByRole('alert')).toHaveTextContent('Choose up to five files.');
    fireEvent.click(screen.getByRole('button', { name: 'Replace' }));
    select(picker(), file('a.svg'), file('b.xlsx'));
    expect(screen.getByRole('alert')).toHaveTextContent('Choose up to five files.');
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(dropZone());
    select(picker(), file('valid.xlsx'));
    await screen.findByText('valid.xlsx');
    expect(screen.getByText('existing.pdf')).toBeVisible();
  });

  it('prevents conflicting drops during decoding and submission and ignores a cancelled picker', async () => {
    const pending = Promise.withResolvers();
    decode.mockReturnValueOnce(pending.promise);
    const view = render(<Form />);
    select(picker());
    expect(preparing).not.toHaveBeenCalled();
    select(picker(), file('first.webp'));
    expect(screen.getByText('Reading…')).toBeVisible();
    expect(dropZone()).toBeDisabled();
    drop(file('extra.csv'));
    await act(async () => {
      pending.resolve();
    });
    expect(onChange).toHaveBeenCalledTimes(1);
    view.rerender(<Form busy />);
    expect(screen.getByRole('button', { name: 'Remove' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Replace' })).toBeDisabled();
    expect(screen.getByLabelText('Take a photo')).toBeDisabled();
    drop(file('busy.pdf'));
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('ignores a thumbnail arriving after its file was removed', async () => {
    const pending = Promise.withResolvers();
    decode.mockReturnValueOnce(pending.promise);
    render(<Form initial={[file('removed.jpg')]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    await act(async () => {
      pending.resolve();
    });
    expect(document.querySelector('.sh-private-thumb')).toBeNull();
    expect(revoke).toHaveBeenCalledTimes(1);
  });

  it('shows a localized error when a consumer cannot accept a decoded file', async () => {
    localStorage.setItem(STORAGE_KEYS.language, 'ar');
    onChange.mockImplementationOnce(() => {
      throw 'rejected';
    });
    render(<Form />);
    select(picker(), file('private.pdf'));
    expect(await screen.findByRole('alert')).toHaveTextContent('تعذر فتح الملف.');
    expect(preparing).toHaveBeenLastCalledWith(false);
  });
});

describe('Private upload lifecycle', () => {
  let transfer;
  function Panel() {
    transfer = usePrivateTransfer();
    return transfer.status;
  }
  it('allows cancellation before verification and cleans up the active request on navigation', () => {
    const view = render(<Panel />);
    let first;
    act(() => {
      first = transfer.start();
    });
    act(() => first.report(46));
    expect(screen.getByRole('progressbar')).toHaveAttribute('value', '46');
    expect(screen.getByRole('status')).toHaveTextContent('46%');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel upload' }));
    expect(first.signal.aborted).toBe(true);
    act(() => transfer.finish());
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    let second;
    act(() => {
      second = transfer.start();
    });
    act(() => second.report(100));
    expect(screen.getByRole('status')).toHaveTextContent('Verifying files…');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    view.unmount();
    expect(second.signal.aborted).toBe(true);
  });

  it('distinguishes actionable upload errors without reflecting internal errors', () => {
    render(<Panel />);
    const messages = {
      artwork_cancelled: 'Upload cancelled',
      artwork_interrupted: 'Connection interrupted',
      invalid_file_size: 'too large',
      files_too_large: 'too large',
      invalid_design_owner: 'Sign in to the account',
      invalid_artwork: 'Could not verify a file',
    };
    for (const [key, message] of Object.entries(messages)) {
      expect(transfer.failure(new Error(key))).toContain(message);
    }
    expect(transfer.failure(new Error('service-internal-detail'))).toBe('');
    expect(transfer.failure(null)).toBe('');
  });
});
