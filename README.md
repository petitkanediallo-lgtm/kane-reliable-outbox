# Kane Reliable Outbox

[العربية](docs/README.ar.md) · [Español](docs/README.es.md) · [Soutenir le projet](docs/SUPPORT.md)

**Mamadou Kane Diallo** · petitkanediallo@gmail.com · 0.1.0 · MIT

Sur une connexion instable, le serveur peut enregistrer « Le colis est arrivé » juste avant une coupure. Le téléphone n’obtient aucune confirmation. Comment réessayer sans créer deux messages ?

Kane Reliable Outbox enregistre le message dans IndexedDB avant l’envoi. Chaque tentative garde la même clé. Le récepteur SQLite conserve le message et son reçu dans une seule transaction. Si le contenu est identique pour ce compte et cette clé, il renvoie le reçu initial. Si le contenu a changé, il répond 409.

## Reproduire une panne en deux minutes

Avec Node.js 24, depuis la racine du projet, sans installation de dépendances :

```sh
npm test
npm run demo
```

1. Ouvrez [la démo locale](http://127.0.0.1:4173). Utilisez des messages fictifs.
2. Cochez **Perdre la prochaine confirmation** puis ajoutez un message. Le serveur coupe la connexion après validation de la transaction.
3. Observez le même début de clé dans les deux colonnes. Le nombre de tentatives augmente côté client. Une seule ligne existe pour cette clé sur le serveur.
4. Pour tester la reprise, suspendez les envois, ajoutez un autre message, rechargez cette page puis décochez la suspension. Fermez les autres onglets pour isoler cet essai.

La démo lie le serveur à l’interface locale. Elle utilise un seul compte fictif et garde les messages en clair dans le navigateur et le fichier local `demo-messages.sqlite`. Arrêtez avec Ctrl+C. La suspension empêche les envois de cet onglet, tout en laissant la colonne SQLite se rafraîchir.

## Brancher une interface

Servez les modules de `src/` sur votre origine HTTPS. Dans cet exemple, votre application fournit `session` et `onSessionRestored`. La session doit rester vérifiable au moment de chaque envoi.

```js
import { Outbox, httpSender } from './src/outbox.js';
import { openOutboxStore } from './src/indexeddb.js';

const box = new Outbox({
  store: await openOutboxStore(),
  getScope: () => session.currentUser?.id,
  send: httpSender('/api/messages')
});
const id = await box.enqueue({ text: 'Le colis est arrivé.' });
await box.flush();
onSessionRestored(async () => {
  await box.resumeAuthentication();
  await box.flush();
});
```

Conservez la clé pour une même intention utilisateur. Deux appels à `enqueue` sans identifiant explicite créent deux messages distincts. Un nouvel appel avec `{id}` comme deuxième argument permet de réutiliser la clé. Affichez les erreurs d’écriture avant de vider la saisie. Appelez `flush` au démarrage, au retour du réseau et périodiquement tant que la session est active. La bibliothèque ne programme aucun service en arrière-plan.

### Contrat du serveur

- POST JSON `{scope, payload}`, en-tête `Idempotency-Key`. Identifiants de 1 à 128 caractères parmi lettres ASCII, chiffres, point, tiret, tiret bas et deux-points.
- Déduisez le propriétaire de la session authentifiée à chaque appel. Refusez un périmètre différent. Vérifiez aussi les droits, la protection CSRF, le type et la taille des données. L’exemple local n’implémente aucune authentification réelle.
- Répondez 201 à la création, 200 à la répétition avec le même reçu, par exemple `{"key":"m1","receipt":{"id":"r1","acceptedAt":1797182400000}}`. La date est en millisecondes Unix.
- Un accusé invalide, une coupure, un délai dépassé, 408, 429 ou une erreur 5xx déclenchent une nouvelle tentative différée. Les réponses 401/403 suspendent le compte jusqu’à reprise explicite. Les autres erreurs bloquent le message concerné.
- Gardez les clés aussi longtemps que des reprises sont possibles. Les effets externes, comme l’envoi d’un SMS, exigent leur propre mécanisme de déduplication. Le reçu confirme uniquement l’écriture sur ce serveur.

## Limites et contributions

Prototype destiné aux petites files. Les lignes confirmées restent en mémoire persistante et la sélection charge les lignes du compte. Définissez une politique de purge, protégez les appareils partagés et testez les quotas avant tout usage réel. Le navigateur peut supprimer le stockage. L’ordre de livraison peut varier. Les tests Node utilisent un adaptateur mémoire côté client et un vrai récepteur HTTP/SQLite. La démo permet de tester IndexedDB séparément.

Pour contribuer, ajoutez un test qui reproduit la panne, exécutez `npm test` et n’incluez aucune donnée privée. Pour un problème de sécurité, contactez l’auteur directement. Implémentation assistée par IA d’un mécanisme connu de file d’envoi et de déduplication.

[Licence MIT](LICENSE) · [Citation](CITATION.cff) · [IndexedDB sur MDN](https://developer.mozilla.org/en-US/docs/Web/API/IndexedDB_API/Using_IndexedDB) · [Transactions SQLite](https://www.sqlite.org/lang_transaction.html)
