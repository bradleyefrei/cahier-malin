# Cahier Malin — gérer la version bêta

L'appli téléphone est une **appli web** : pas d'App Store. On ouvre un lien dans Safari ou Chrome et on l'ajoute à l'écran d'accueil. Elle s'ouvre ensuite comme une vraie appli et marche sans réseau.

Pour l'instant (bêta), il y a **un compte par personne** et **un espace privé chacun**. Toi seul crées les comptes.

---

## 1. Mise en route (une seule fois)

1. **Supabase** : crée un nouveau projet, région **Paris (eu-west-3)**.
2. **SQL Editor** : colle tout le fichier `supabase/schema.sql`, puis *Run*. Tu peux le relancer sans risque après chaque mise à jour.
3. **Authentication > Sign In / Providers** : désactive *Allow new users to sign up*. Ainsi, personne ne peut créer de compte sans toi.
4. **Authentication > URL Configuration** : *Site URL* = `https://bradleyefrei.github.io/cahier-malin/`. Les liens d'invitation et de mot de passe oublié mènent alors à l'appli.
5. **Project Settings > API** : envoie-moi l'**URL du projet** et la clé **anon public**, que je mets dans l'appli. N'envoie jamais la clé *service_role*.
6. **GitHub > Settings > Pages > Source : « GitHub Actions »**. À chaque `git push`, l'appli téléphone est mise en ligne toute seule.

## 2. Inviter quelqu'un

Dans Supabase : **Authentication > Users > Add user**. Deux façons :

**A. Invitation par e-mail (conseillé)** : *Send invitation*, puis son e-mail.
1. La personne reçoit un e-mail et touche le lien sur son téléphone (Safari sur iPhone).
2. L'appli s'ouvre sur « Bienvenue ! Choisis ton mot de passe ». Elle le choisit, et c'est prêt.
3. Tu ne connais jamais son mot de passe.
4. Le lien ne sert qu'une fois et expire au bout de 24 h. S'il ne marche plus, elle tape son e-mail dans l'appli et touche « Mot de passe oublié ? ».

**B. Compte créé avec un mot de passe** : *Create new user*, puis son e-mail et un mot de passe provisoire, avec **Auto Confirm User** coché.
1. Donne-lui ce mot de passe de vive voix ou par message, pas dans le même message que l'e-mail.
2. Elle se connecte, puis va dans **Moi > 🔑 Changer mon mot de passe** pour en choisir un à elle.

> Supabase gratuit n'envoie que quelques e-mails par heure. Si un e-mail n'arrive pas, attends un peu et regarde dans les spams.

Envoie-lui ensuite :

- le lien de l'appli : `https://bradleyefrei.github.io/cahier-malin/` ;
- si elle a un PC, Cahier Malin pour Windows. Elle se connecte dans *Réglages > Téléphone et compte en ligne* avec le même e-mail. Sur un PC peu puissant, coche **« Mode léger »** dans les mêmes réglages.

> Sans PC allumé avec Cahier Malin ouvert, les enregistrements faits au téléphone attendent sur son compte : rien n'est perdu, ils sont traités dès que l'ordi s'ouvre.

## 3. Au quotidien

| Besoin | Où |
|---|---|
| Mot de passe oublié | Elle touche « Mot de passe oublié ? » dans l'appli, ou toi : *Users > … > Send password recovery* |
| Retirer quelqu'un | *Users > … > Delete user* : ses cours et enregistrements sont effacés avec son compte |
| Place utilisée | *Storage* (audios en attente, effacés après transcription) et *Database* |
| Limites gratuites | 500 Mo de base, 1 Go de fichiers, 50 Mo par enregistrement. Un projet **inutilisé 7 jours** est mis en pause : un clic sur *Restore* le relance |

**Confidentialité dans l'appli** : chaque compte ne voit que ses cours, et ce contrôle est fait par la base elle-même, pas seulement par l'appli. En revanche, toi, en tant que gestionnaire, tu peux techniquement tout voir dans le tableau de bord Supabase. Dis-le aux personnes que tu invites.

---

## 4. Avant d'ouvrir à plus de monde ou de vendre : RGPD

À faire **avant** de partager au-delà de quelques proches :

- [ ] **Accord des profs pour enregistrer.** Leur voix et leur cours leur appartiennent. Vérifier le règlement de l'établissement, et demander l'accord à l'oral ou par écrit. Dès la bêta, c'est mieux de le faire.
- [ ] **Politique de confidentialité** dans l'appli : ce qui est collecté (e-mail, cours, audios), pourquoi, combien de temps, qui y a accès (toi, Supabase), comment demander l'effacement.
- [ ] **Base légale et consentement** : case à cocher à l'inscription (CGU et confidentialité acceptées).
- [ ] **Hébergement dans l'UE** : Paris, c'est bon. Accepter le **DPA** de Supabase (accord de traitement des données) dans les réglages de l'organisation.
- [ ] **Droits des personnes** : export de ses données, suppression du compte depuis l'appli (aujourd'hui, c'est toi qui le fais).
- [ ] **Durées de conservation** : audio effacé dès la transcription (déjà en place) ; fixer une durée pour les comptes inactifs.
- [ ] **Registre des traitements** (document simple tenu par le responsable) et **mentions légales**.
- [ ] **Sécurité** : sauvegardes (offre payante de Supabase), accès admin protégé par double authentification.
- [ ] Si c'est vendu : statut d'entreprise, CGV, facturation. Revoir aussi les limites de l'offre gratuite de Supabase.

Quand tu voudras passer cette étape, dis-le-moi : on reprend la liste point par point.
