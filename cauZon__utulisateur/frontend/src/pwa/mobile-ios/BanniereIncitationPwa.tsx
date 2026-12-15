/**
 * BanniereIncitationPwa (Web / PWA)
 *
 * Désactivée volontairement afin d'éviter la double bannière et la boucle
 * périodique de 17 s : l'invitation d'installation PWA unique, discrète et
 * fermable est assurée par `BanniereInstallationPwaTop` dans `App.tsx`.
 */

export interface BanniereIncitationPwaProps {
  onSInscrire?: () => void;
}

export default function BanniereIncitationPwa(_props: BanniereIncitationPwaProps) {
  return null;
}
