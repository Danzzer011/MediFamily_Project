import type { ProfileInvitation, ProfileMember } from '../models/Sharing';
import { DATA_SOURCE } from '../config/dataSource';
import { demoSharingRepository } from './demo/demoSharingRepository';
import { supabaseSharingRepository } from './supabase/supabaseSharingRepository';

/**
 * Invitations and memberships (FR09). Only a profile's creator can invite,
 * cancel invitations or revoke members; shared members can leave.
 */
export type SharingRepository = {
  /** Pending invitations addressed to the signed-in account. */
  listMyPendingInvitations(): Promise<ProfileInvitation[]>;
  /** Creator only: pending invitations sent for a profile. */
  listPendingInvitations(profileId: string): Promise<ProfileInvitation[]>;
  /** Accepted shared members of a profile (excluding the creator). */
  listMembers(profileId: string): Promise<ProfileMember[]>;
  /**
   * Creator only. Rejects unknown emails, the creator, existing members and
   * accounts that already have a pending invitation for this profile.
   */
  inviteByEmail(profileId: string, email: string): Promise<ProfileInvitation>;
  cancelInvitation(invitationId: string, expectedVersion: number): Promise<void>;
  /** Accepting grants access to the existing profile; no copy is made. */
  respondToInvitation(invitationId: string, expectedVersion: number, accept: boolean): Promise<void>;
  revokeMember(profileId: string, userId: string): Promise<void>;
  leaveProfile(profileId: string): Promise<void>;
};

// Demo data by default; Supabase when EXPO_PUBLIC_DATA_SOURCE=supabase (see src/config/dataSource.ts).
export const sharingRepository: SharingRepository = DATA_SOURCE === 'supabase' ? supabaseSharingRepository : demoSharingRepository;
