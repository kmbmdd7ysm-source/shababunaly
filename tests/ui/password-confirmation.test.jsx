import { render, fireEvent, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import SecuritySection from '../../src/pages/account/SecuritySection.tsx';

it.each(['en', 'ar'])(
  'only confirms a changed password after the server returns the user (%s)',
  async (lang) => {
    const change = vi
      .fn()
      .mockResolvedValueOnce({
        data: null,
        error: new Error('Choose a stronger password with at least 8 characters.'),
      })
      .mockResolvedValueOnce({ data: { user: null }, error: null })
      .mockRejectedValueOnce(new Error('network timeout'))
      .mockResolvedValueOnce({ data: { user: { id: 'own' } }, error: null });
    const pick = (value) => value[lang];
    render(<SecuritySection auth={{ updatePassword: change }} lang={lang} pick={pick} />);
    const input = screen.getByLabelText(lang === 'en' ? 'New password' : 'كلمة المرور الجديدة');
    const submit = screen.getByRole('button', {
      name: lang === 'en' ? 'Update password' : 'تحديث كلمة المرور',
    });
    const saved = lang === 'en' ? 'Password changed.' : 'تم تغيير كلمة المرور.';
    fireEvent.change(input, { target: { value: 'fixture-secret' } });
    for (let i = 1; i <= 3; i++) {
      fireEvent.click(submit);
      await waitFor(() => expect(submit).toBeEnabled());
      expect(change).toHaveBeenCalledTimes(i);
      expect(screen.getByRole('status')).not.toHaveTextContent(saved);
      expect(input).toHaveValue('fixture-secret');
      if (i === 1)
        expect(screen.getByRole('status')).toHaveTextContent(
          lang === 'en' ? /stronger password/ : /كلمة مرور/,
        );
    }
    fireEvent.change(input, { target: { value: 'second-local-fixture' } });
    fireEvent.click(submit);
    await screen.findByText(saved);
    expect(input).toHaveValue('');
  },
);
