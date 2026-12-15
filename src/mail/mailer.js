import nodemailer from 'nodemailer';
import { config } from '../config.js';
import { logger } from '../logger.js';

// Trois modes (MAIL_MODE) :
// - smtp : envoi réel par le serveur SMTP de SMTP_URL (production) ;
// - log : l'email est écrit dans les journaux, pour développer sans boîte mail (refusé en production) ;
// - memory : l'email est gardé en mémoire, pour les tests automatisés.
export const sentMails = [];

let transport;
function smtp() {
  if (!config.mail.smtpUrl) throw new Error('SMTP_URL est requis avec MAIL_MODE=smtp');
  transport ??= nodemailer.createTransport(config.mail.smtpUrl);
  return transport;
}

export async function sendMail({ to, subject, text }) {
  const mail = { from: config.mail.from, to, subject, text };
  switch (config.mail.mode) {
    case 'memory':
      sentMails.push(mail);
      return;
    case 'log':
      logger.info({ mail }, 'Email (mode log, développement uniquement)');
      return;
    default:
      await smtp().sendMail(mail);
  }
}

/** Une date en toutes lettres, à l'heure de Dijon : « 24 décembre 2026 ». */
function formatDate(date) {
  return new Intl.DateTimeFormat('fr-FR', { dateStyle: 'long', timeZone: 'Europe/Paris' }).format(date);
}

// Les textes des emails. Ils restent sobres et ne contiennent que le nécessaire.
export const templates = {
  registrationCode: (code) => ({
    subject: 'Ton code de confirmation EmploiGo',
    text:
      `Bonjour,\n\nVoici ton code pour confirmer ton adresse email sur EmploiGo : ${code}\n\n` +
      'Il est valable 15 minutes. Si tu n’as rien demandé, ignore ce message : aucun compte ne sera créé.\n',
  }),
  accountAlreadyExists: () => ({
    subject: 'Inscription EmploiGo',
    text:
      'Bonjour,\n\nQuelqu’un a voulu créer un compte EmploiGo avec cette adresse, mais tu en as déjà un.\n' +
      'Connecte-toi avec ton pseudo ou ton email. Mot de passe oublié ? Utilise « Mot de passe oublié » dans l’application.\n' +
      'Si ce n’était pas toi, ignore ce message.\n',
  }),
  passwordReset: (link) => ({
    subject: 'Réinitialiser ton mot de passe EmploiGo',
    text:
      `Bonjour,\n\nPour choisir un nouveau mot de passe, ouvre ce lien (valable 30 minutes, une seule fois) :\n${link}\n\n` +
      'Si tu n’as rien demandé, ignore ce message : ton mot de passe ne change pas.\n',
  }),
  googleLinked: () => ({
    subject: 'Ton compte EmploiGo est lié à Google',
    text:
      'Bonjour,\n\nTu viens de te connecter à EmploiGo avec Google : ton compte est maintenant lié à ce compte Google.\n' +
      'Ton mot de passe EmploiGo fonctionne toujours.\n' +
      'Si ce n’était pas toi, change ton mot de passe Google et préviens ta conseillère ou ton conseiller de la Mission Locale.\n',
  }),
  passwordChanged: () => ({
    subject: 'Ton mot de passe EmploiGo a changé',
    text:
      'Bonjour,\n\nLe mot de passe de ton compte EmploiGo vient d’être changé et tes autres connexions ont été fermées.\n' +
      'Si ce n’était pas toi, utilise tout de suite « Mot de passe oublié » et préviens ta conseillère ou ton conseiller de la Mission Locale.\n',
  }),
  accountDeletionRequested: (erasureDate) => ({
    subject: 'Suppression de ton compte EmploiGo',
    text:
      'Bonjour,\n\nTu as demandé la suppression de ton compte EmploiGo. Tes connexions ont été fermées.\n' +
      `Ton compte et toutes ses données (favoris, démarches, historique) seront supprimés définitivement le ${formatDate(erasureDate)}.\n` +
      'Tu as changé d’avis ? Connecte-toi avant cette date : la suppression sera annulée.\n' +
      'Si ce n’était pas toi, connecte-toi tout de suite, change ton mot de passe et préviens ta conseillère ou ton conseiller de la Mission Locale.\n',
  }),
  accountDeletionCancelled: () => ({
    subject: 'Suppression de ton compte EmploiGo annulée',
    text:
      'Bonjour,\n\nUne connexion à ton compte EmploiGo vient d’avoir lieu : la suppression de ton compte est annulée et tes données sont conservées.\n' +
      'Si ce n’était pas toi, change ton mot de passe et préviens ta conseillère ou ton conseiller de la Mission Locale.\n',
  }),
};

/** Un envoi qui ne doit pas faire échouer la requête (notification) : l'échec est seulement journalisé. */
export async function sendMailQuietly(to, template) {
  try {
    await sendMail({ to, ...template });
  } catch (error) {
    logger.warn({ err: error }, 'Notification par email non envoyée');
  }
}
