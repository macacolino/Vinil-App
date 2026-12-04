/**
 * Configuração web do projeto Firebase (Console do Firebase > Configurações do
 * projeto > Seus apps > app da Web). Esses valores são PÚBLICOS por design: só
 * identificam o projeto, e quem protege os dados são as regras do Firestore
 * (firestore.rules) e o login. Por isso ficam no código, e não em secrets.
 *
 * Enquanto estiver null, o app continua usando o Supabase (se configurado).
 * Em builds de teste, VITE_FIREBASE_CONFIG (JSON) tem prioridade.
 */
import type { FirebaseOptions } from 'firebase/app'

export const FIREBASE_CONFIG: FirebaseOptions | null = null
