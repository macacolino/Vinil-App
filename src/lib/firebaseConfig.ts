/**
 * Configuração web do projeto Firebase (Console do Firebase > Configurações do
 * projeto > Seus apps > app da Web). Esses valores são PÚBLICOS por design: só
 * identificam o projeto, e quem protege os dados são as regras do Firestore
 * (firestore.rules) e o login. Por isso ficam no código, e não em secrets.
 *
 * Com esta configuração preenchida, o app usa o Firebase (o Supabase vira
 * reserva). Em builds de teste, VITE_FIREBASE_CONFIG (JSON) tem prioridade.
 */
import type { FirebaseOptions } from 'firebase/app'

export const FIREBASE_CONFIG: FirebaseOptions | null = {
  apiKey: 'AIzaSyDXtdqZUrxHpagqgfRPJjw95kS_yPBwqBU',
  authDomain: 'vinil-5e91a.firebaseapp.com',
  projectId: 'vinil-5e91a',
  storageBucket: 'vinil-5e91a.firebasestorage.app',
  messagingSenderId: '20160495099',
  appId: '1:20160495099:web:d0d517a625b39518121f5e',
}
