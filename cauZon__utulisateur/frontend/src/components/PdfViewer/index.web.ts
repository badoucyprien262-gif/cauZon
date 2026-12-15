// Façade unique PDF (Web / PWA — routage explicite desktop / android / ios)
export * from './types';
export * from './LecteurPdf.web';
export * from '../../pwa/shared/LecteurPwaMobile';
export { LecteurPdfDesktop } from '../../pwa/desktop/LecteurPdfDesktop';
export { LecteurPdfAndroid } from '../../pwa/mobile-android/LecteurPdfAndroid';
export { LecteurPdfIos } from '../../pwa/mobile-ios/LecteurPdfIos';
