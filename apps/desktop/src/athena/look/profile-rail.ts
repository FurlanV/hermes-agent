/**
 * F37: the strip of profiles at the foot of the left panel is a house and three dots for a user with one profile on one
 * gateway: nothing to choose. The look hides it then. With a second profile or gateway it is the way to change, and stays.
 *
 * It is hidden and not taken out: it also holds the dialog that "New profile" opens, where a role may use it.
 */

import { computed } from 'nanostores'

import { $modeContext } from '@/store/interface-mode'

import { $athenaLook } from './look'

export const $oneProfile = computed(
  [$athenaLook, $modeContext],
  (look, { connectionCount, profileCount }) => look && profileCount <= 1 && connectionCount <= 1
)
