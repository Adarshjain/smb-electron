import { describe, expect, it, vi } from 'vitest';
import { render, screen, userEvent } from '@/test/test-utils';
import { CrudCompany } from './CrudCompany';

// The form's checkbox measures itself with `new ResizeObserver(...)`.
vi.stubGlobal(
  'ResizeObserver',
  class {
    observe = vi.fn();
    unobserve = vi.fn();
    disconnect = vi.fn();
  }
);

function setup(existing: { name: string }[]) {
  const read = vi.fn().mockResolvedValue({ success: true, data: existing });
  const create = vi.fn().mockResolvedValue({ success: true });
  window.api = { db: { read, create } } as unknown as Window['api'];
  return { read, create };
}

async function createCompany(name: string) {
  render(<CrudCompany />);
  await userEvent.click(screen.getByRole('button', { name: 'Create Company' }));
  await userEvent.type(screen.getByLabelText('Name'), name);
  await userEvent.click(screen.getByRole('button', { name: 'Create Company' }));
}

describe('CrudCompany', () => {
  it('refuses to create a company under a name already in use', async () => {
    const { read, create } = setup([{ name: 'Mahaveer Bankers' }]);

    await createCompany('Mahaveer Bankers');

    expect(
      await screen.findByText(
        'A company named "Mahaveer Bankers" already exists'
      )
    ).toBeInTheDocument();
    expect(read).toHaveBeenCalledWith(
      'companies',
      { name: 'Mahaveer Bankers' },
      '*',
      false
    );
    expect(create).not.toHaveBeenCalled();
  });

  it('creates a company under a new name', async () => {
    const { create } = setup([]);

    await createCompany('New Bankers');

    await vi.waitFor(() =>
      expect(create).toHaveBeenCalledWith(
        'companies',
        expect.objectContaining({ name: 'New Bankers', next_serial: 'A-1' })
      )
    );
  });
});
