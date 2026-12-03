import { getSupabase, requireUserId } from '../../config/supabase';
import { AppError } from '../../models/errors';
import type { InvitationStatus, ProfileInvitation, ProfileMember } from '../../models/Sharing';
import { validateEmail } from '../../models/validation';
import type { SharingRepository } from '../sharingRepository';
import { unwrap } from './supabaseErrors';

// One row of the profile_invitations table (see supabase/migrations).
type InvitationRow = {
  id: string;
  version: number;
  created_at: string;
  updated_at: string;
  profile_id: string;
  recipient_user_id: string;
  recipient_email: string;
  status: InvitationStatus;
  profile_name: string;
  inviter_email: string;
};

type MemberRow = { profile_id: string; user_id: string; email: string; joined_at: string };

const INVITATION_COLUMNS =
  'id, version, created_at, updated_at, profile_id, recipient_user_id, recipient_email, status, profile_name, inviter_email';

export function toInvitation(row: InvitationRow): ProfileInvitation {
  return {
    id: row.id,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    profileId: row.profile_id,
    recipientUserId: row.recipient_user_id,
    recipientEmail: row.recipient_email,
    status: row.status,
    profileName: row.profile_name,
    inviterEmail: row.inviter_email,
  };
}

function toMember(row: MemberRow): ProfileMember {
  return { profileId: row.profile_id, userId: row.user_id, email: row.email, joinedAt: row.joined_at };
}

// Invitations and memberships (FR09). Creating, accepting and cancelling invitations run as
// database functions, which check the permissions and the version in one step.
export const supabaseSharingRepository: SharingRepository = {
  async listMyPendingInvitations() {
    const userId = await requireUserId();
    const rows = unwrap(
      await getSupabase()
        .from('profile_invitations')
        .select(INVITATION_COLUMNS)
        .eq('recipient_user_id', userId)
        .eq('status', 'pending')
        .order('created_at', { ascending: true }),
    ) as InvitationRow[];
    return rows.map(toInvitation);
  },

  // Row-level security only shows a profile's invitations to its creator.
  async listPendingInvitations(profileId) {
    const isCreator = unwrap(await getSupabase().rpc('is_profile_creator', { p_profile_id: profileId })) as boolean;
    if (!isCreator) throw new AppError('not_allowed');
    const rows = unwrap(
      await getSupabase()
        .from('profile_invitations')
        .select(INVITATION_COLUMNS)
        .eq('profile_id', profileId)
        .eq('status', 'pending')
        .order('created_at', { ascending: true }),
    ) as InvitationRow[];
    return rows.map(toInvitation);
  },

  async listMembers(profileId) {
    const rows = unwrap(await getSupabase().rpc('list_profile_members', { p_profile_id: profileId })) as MemberRow[];
    return rows.map(toMember);
  },

  async inviteByEmail(profileId, email) {
    const problem = validateEmail(email);
    if (problem) throw new AppError('validation', problem);
    const row = unwrap(
      await getSupabase().rpc('invite_by_email', { p_profile_id: profileId, p_email: email.trim() }),
    ) as InvitationRow;
    return toInvitation(row);
  },

  async cancelInvitation(invitationId, expectedVersion) {
    unwrap(
      await getSupabase().rpc('cancel_invitation', {
        p_invitation_id: invitationId,
        p_expected_version: expectedVersion,
      }),
    );
  },

  async respondToInvitation(invitationId, expectedVersion, accept) {
    unwrap(
      await getSupabase().rpc('respond_to_invitation', {
        p_invitation_id: invitationId,
        p_expected_version: expectedVersion,
        p_accept: accept,
      }),
    );
  },

  // Creator only (enforced by the database).
  // Creator only, checked by the server function revoke_member. Someone who already left
  // gives 'stale_record' (reload the list); a profile that is gone gives 'not_found'.
  async revokeMember(profileId, userId) {
    unwrap(await getSupabase().rpc('revoke_member', { p_profile_id: profileId, p_user_id: userId }));
  },

  // A shared member removes their own access (server function leave_profile).
  // The creator cannot leave their own profile: the server answers 'not_allowed'.
  async leaveProfile(profileId) {
    const result = await getSupabase().rpc('leave_profile', { p_profile_id: profileId });
    try {
      unwrap(result);
    } catch (error) {
      if (error instanceof AppError && error.code === 'not_allowed') {
        throw new AppError('not_allowed', 'The creator cannot leave their own profile.');
      }
      throw error;
    }
  },
};
