/**
 * Module Paiement Mobile Money — cauZon
 * Passerelle UNIQUE et EXCLUSIVE : FEEXPAY (initialisation & confirmation 100 % serveur)
 */

export {
  TARIFS_OFFICIELS_FCFA,
  formatPhoneFeexPay,
  initierPaiementFeexPay,
  verifierStatutPaiementIntent,
  attendreConfirmationPaiement,
} from './feexpay';
export type {
  FeexPayOperateur,
  InitPaiementParams,
  InitPaiementResult,
  StatutPaiementResult,
} from './feexpay';

export {
  verifierEligibiliteAchat,
  verifierEstEnLigne,
  useEligibiliteAchat,
} from '../servicePaiement';
export type { OptionsEligibiliteAchat } from '../servicePaiement';
