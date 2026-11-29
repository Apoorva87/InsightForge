import { describe, expect, it } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { renderApp } from '../test/mockApp';

// M3 slice 2: the Members page against the mock of builder's contract.
const rows = (table: HTMLElement) => within(table).getAllByRole('row').slice(1);

describe('members page', () => {
  it('lists members with their roles, marks the caller and the last admin', async () => {
    await renderApp('/a/north/members', 'owner');
    expect(await screen.findByRole('heading', { level: 1, name: 'Members' })).toBeInTheDocument();
    expect(screen.getByText('North Academy · Admin, publisher')).toBeInTheDocument();
    const table = screen.getByRole('table', { name: 'Members' });
    const owner = rows(table).find((r) => r.textContent!.includes('Owner'))!;
    expect(owner).toHaveTextContent('Owner (you)owner@edumentor.testAdminPublisher');
    expect(owner).toHaveTextContent('Last admin, can’t be removed');
    expect(within(owner).queryByRole('button', { name: /Remove|Leave/ })).toBeNull();
    const dana = rows(table).find((r) => r.textContent!.includes('Dana'))!;
    expect(dana).toHaveTextContent('Educator');
    expect(within(dana).getByRole('button', { name: 'Remove Dana' })).toBeInTheDocument();
    expect(screen.getByText(/^7 members$/)).toBeInTheDocument();
    expect(document.title).toBe('Members · North Academy');
  });

  it('is unavailable to anyone but an admin, without asking the server', async () => {
    const { calls } = await renderApp('/a/north/members', 'dana');
    expect(await screen.findByRole('heading', { name: "This page isn't available." })).toBeInTheDocument();
    expect(calls.filter((c) => c.includes('/members'))).toEqual([]);
  });

  it('invites by email and role, lists the invitation and revokes it', async () => {
    const { bodies } = await renderApp('/a/north/members', 'owner');
    await screen.findByRole('table', { name: 'Members' });
    fireEvent.change(screen.getByLabelText('Email address'), { target: { value: 'not-an-address' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send invitation' }));
    expect(await screen.findByText('Enter an email address, like name@example.com.')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Email address'), { target: { value: 'priya@edumentor.test' } });
    fireEvent.change(screen.getByLabelText('Role'), { target: { value: 'educator' } });
    expect(screen.getByText(/Builds courses and playlists and sees their groups’ progress\./)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Send invitation' }));
    expect(await screen.findByText('Invitation sent to priya@edumentor.test as educator. It works only for the account with that address.')).toBeInTheDocument();
    expect(bodies.find((b) => b.call === 'POST /api/a/north/invitations')!.body).toEqual({ email: 'priya@edumentor.test', roles: ['educator'] });
    const pending = await screen.findByRole('table', { name: 'Pending invitations' });
    expect(rows(pending)[0]).toHaveTextContent('priya@edumentor.testEducatorin 7 days');
    expect(screen.getByText(/1 invitation pending/)).toBeInTheDocument();
    fireEvent.click(within(pending).getByRole('button', { name: 'Revoke the invitation for priya@edumentor.test' }));
    expect(await screen.findByText(/Revoked the invitation for priya@edumentor.test\./)).toBeInTheDocument();
    expect(await screen.findByText('No invitations are waiting.')).toBeInTheDocument();
  });

  it('explains a server refusal of an invitation, field by field', async () => {
    await renderApp('/a/north/members', 'owner', {}, async (direct) => {
      await direct('POST', '/api/a/north/invitations', { email: 'lee@edumentor.test', roles: ['learner'] });
    });
    await screen.findByRole('table', { name: 'Pending invitations' });
    fireEvent.change(screen.getByLabelText('Email address'), { target: { value: 'lee@edumentor.test' } });
    fireEvent.change(screen.getByLabelText('Role'), { target: { value: 'admin' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send invitation' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t send the invitation. There is already a pending invitation for this address.');
  });

  it('changes a member’s roles in a dialog and keeps the admin box locked for the last admin', async () => {
    const { bodies } = await renderApp('/a/north/members', 'owner');
    const table = await screen.findByRole('table', { name: 'Members' });
    fireEvent.click(within(table).getByRole('button', { name: 'Change roles for Dana' }));
    const dialog = await screen.findByRole('dialog', { name: 'Roles for Dana' });
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /^Publisher/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save roles' }));
    expect(await screen.findByText('Dana is now publisher, educator in North Academy.')).toBeInTheDocument();
    expect(bodies.find((b) => b.call.startsWith('PATCH'))!.body).toEqual({ roles: ['educator', 'publisher'] });
    await waitFor(() => expect(rows(screen.getByRole('table', { name: 'Members' })).find((r) => r.textContent!.includes('Dana'))).toHaveTextContent('PublisherEducator'));

    fireEvent.click(within(screen.getByRole('table', { name: 'Members' })).getByRole('button', { name: 'Change roles for Owner' }));
    const own = await screen.findByRole('dialog', { name: 'Roles for Owner' });
    expect(within(own).getByRole('checkbox', { name: /^Admin/ })).toBeDisabled();
    expect(own).toHaveTextContent('An academy needs at least one admin.');
  });

  it('shows the server’s refusal when the last admin would go (another admin stepped down meanwhile)', async () => {
    const DANA = '30000000-0000-4000-8000-000000000004';
    const { direct } = await renderApp('/a/north/members', 'owner', {}, async (setup) => {
      await setup('PATCH', `/api/a/north/members/${DANA}`, { roles: ['admin', 'educator'] });
    });
    const table = await screen.findByRole('table', { name: 'Members' });
    fireEvent.click(within(table).getByRole('button', { name: 'Change roles for Owner' }));
    const dialog = await screen.findByRole('dialog', { name: 'Roles for Owner' });
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /^Admin/ }));
    expect(dialog).toHaveTextContent('You’ll stop being an admin here, and lose this page.');
    await direct('PATCH', `/api/a/north/members/${DANA}`, { roles: ['educator'] }, 'dana'); // Dana steps down in her own tab
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save roles' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Couldn’t change Owner’s roles.Keep at least one active admin in this academy.');
  });

  it('removes a member after confirmation', async () => {
    await renderApp('/a/north/members', 'owner');
    const table = await screen.findByRole('table', { name: 'Members' });
    fireEvent.click(within(table).getByRole('button', { name: 'Remove Dana' }));
    const dialog = await screen.findByRole('dialog', { name: 'Remove Dana?' });
    expect(dialog).toHaveTextContent('Dana will lose access to North Academy');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove' }));
    expect(await screen.findByText('Removed Dana from North Academy.')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('table', { name: 'Members' })).not.toHaveTextContent('Dana'));
  });

  it('after you give up your own admin role, the navigation follows and you leave the page', async () => {
    const DANA = '30000000-0000-4000-8000-000000000004';
    await renderApp('/a/north/members', 'owner', {}, async (setup) => {
      await setup('PATCH', `/api/a/north/members/${DANA}`, { roles: ['admin', 'educator'] });
    });
    const table = await screen.findByRole('table', { name: 'Members' });
    fireEvent.click(within(table).getByRole('button', { name: 'Change roles for Owner' }));
    const dialog = await screen.findByRole('dialog', { name: 'Roles for Owner' });
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /^Admin/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save roles' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Your lessons' })).toBeInTheDocument();
    await waitFor(() => expect(within(screen.getByRole('navigation', { name: 'Academy' })).queryByRole('link', { name: 'Members' })).toBeNull());
    expect(screen.getByRole('button', { name: 'North Academy, Publisher. Switch academy' })).toBeInTheDocument();
  });
});
