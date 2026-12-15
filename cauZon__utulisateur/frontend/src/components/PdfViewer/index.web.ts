// Façade unique PDF (Web / PWA — routage explicite desktop / android / ios)
export * from './types';
export * from './LecteurPdf.web';
export * from './LecteurPwaMobile';
export { LecteurPdfDesktop } from '../LecteurPdfDesktop';
export { LecteurPdfAndroid } from '../LecteurPdfAndroid';
export { LecteurPdfIos } from '../LecteurPdfIos';
