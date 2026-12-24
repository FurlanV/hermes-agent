/**
 * Row F37c: a job started from a chat is a card in it, with the line above the message box and the sessions in the
 * chat's menu. Independent of the look (F37). A file of its own: hermes's components ask it, and need nothing else.
 */

import { computed } from 'nanostores'

import { rowIsOn } from '../look/look'

import { $clientConfig } from './client-config'

export const $jobCardsOn = computed($clientConfig, snapshot => rowIsOn(snapshot, 'F37c'))
