/**
 * Recuperação da coleção a partir de uma nuvem antiga (o Supabase, depois da
 * troca para o Firebase em dez/2026). Só ACRESCENTA e devolve o que se
 * perdeu, nunca apaga:
 *  - artistas, álbuns e cópias que não existem mais neste aparelho voltam;
 *  - álbum que lá estava como "tenho"/"quero" e aqui virou "não tenho" volta
 *    ao que era lá (se os dois estiverem marcados e diferentes, vale o mais
 *    recente pelo userUpdatedAt; empate fica com a nuvem antiga);
 *  - notas vazias, edições escaneadas e preço/raridade manuais são completados;
 *  - cópia existente só tem os campos vazios preenchidos.
 * O que foi apagado de propósito (lápide na nuvem antiga) não volta.
 * Tudo é gravado como alteração do usuário (userUpdatedAt = agora), então
 * vence nos outros aparelhos e sobe para a nuvem nova na próxima sincronização.
 */
import { db } from '../db/db'
import type { Album, AlbumEdition, Artist, Copy, SyncTable } from '../db/types'
import type { CloudProvider, CloudRow } from './cloud'

export interface RecoverResult {
  artistsAdded: number
  albumsAdded: number
  albumsRestored: number
  copiesAdded: number
  copiesFilled: number
  settingsAdded: number
}

const SINCE = '1970-01-01T00:00:00Z'

export async function recoverFrom(cloud: CloudProvider): Promise<RecoverResult> {
  const [tombs, artists, albums, copies, settings] = await Promise.all([
    cloud.fetchTombstonesSince(SINCE),
    cloud.fetchSince('artists', SINCE),
    cloud.fetchSince('albums', SINCE),
    cloud.fetchSince('copies', SINCE),
    cloud.fetchSince('settings', SINCE),
  ])
  const dead = new Set(tombs.map((t) => `${t.table_name}:${t.uid}`))
  const alive = (table: SyncTable) => (r: CloudRow) => !dead.has(`${table}:${r.uid}`)
  const res: RecoverResult = { artistsAdded: 0, albumsAdded: 0, albumsRestored: 0, copiesAdded: 0, copiesFilled: 0, settingsAdded: 0 }

  await db.transaction('rw', db.artists, db.albums, db.copies, db.settings, async () => {
    // 1) artistas que faltam
    for (const r of artists.filter(alive('artists'))) {
      if (await db.artists.where('uid').equals(r.uid).count()) continue
      const data = { ...(r.data as unknown as Artist), uid: r.uid }
      delete data.id
      await db.artists.add(data)
      res.artistsAdded++
    }
    const artistIdByUid = new Map((await db.artists.toArray()).map((a) => [a.uid, a.id!]))

    // 2) álbuns: os que faltam voltam; os que perderam a marca são restaurados
    for (const r of albums.filter(alive('albums'))) {
      const artistId = r.parent_uid ? artistIdByUid.get(r.parent_uid) : undefined
      if (artistId == null) continue
      const remote = r.data as unknown as Album
      const local = await db.albums.where('uid').equals(r.uid).first()
      if (!local) {
        const data = { ...remote, uid: r.uid, artistId }
        delete data.id
        await db.albums.add(data)
        res.albumsAdded++
        continue
      }
      const patch: Partial<Album> = {}
      const rStatus = remote.status ?? 'none'
      if (rStatus !== 'none' && local.status !== rStatus) {
        const localNewer = local.status !== 'none' && (local.userUpdatedAt ?? 0) > (remote.userUpdatedAt ?? 0)
        if (!localNewer) patch.status = rStatus
      }
      if (!local.notes && remote.notes) patch.notes = remote.notes
      const have = new Set((local.editions ?? []).map((e) => e.key))
      const extra = (remote.editions ?? []).filter((e: AlbumEdition) => !have.has(e.key))
      if (extra.length) patch.editions = [...(local.editions ?? []), ...extra]
      if (remote.raritySource === 'manual' && local.raritySource !== 'manual') Object.assign(patch, { rarity: remote.rarity, raritySource: 'manual' })
      if (remote.priceSource === 'manual' && local.priceSource !== 'manual')
        Object.assign(patch, { estimatedPriceUsd: remote.estimatedPriceUsd, priceSource: 'manual' })
      if (Object.keys(patch).length) {
        await db.albums.update(local.id!, patch)
        res.albumsRestored++
      }
    }
    const albumIdByUid = new Map((await db.albums.toArray()).map((a) => [a.uid, a.id!]))

    // 3) cópias: as que faltam voltam; as existentes só ganham os campos vazios.
    // Só para álbuns que estão como "tenho" depois do passo 2: se o usuário
    // desmarcou depois da troca, a cópia não volta.
    for (const r of copies.filter(alive('copies'))) {
      const albumId = r.parent_uid ? albumIdByUid.get(r.parent_uid) : undefined
      if (albumId == null) continue
      if ((await db.albums.get(albumId))?.status !== 'have') continue
      const remote = r.data as unknown as Copy
      const local = (await db.copies.where('uid').equals(r.uid).first()) ?? (await db.copies.where('albumId').equals(albumId).first())
      if (!local) {
        const data = { ...remote, uid: r.uid, albumId }
        delete data.id
        await db.copies.add(data)
        res.copiesAdded++
        continue
      }
      const patch: Record<string, unknown> = {}
      const l = local as unknown as Record<string, unknown>
      for (const [k, v] of Object.entries(remote)) {
        if (['id', 'uid', 'albumId', 'dirty', 'createdAt', 'updatedAt', 'userUpdatedAt'].includes(k)) continue
        if ((l[k] === undefined || l[k] === '') && v !== undefined && v !== '') patch[k] = v
      }
      if (Object.keys(patch).length) {
        await db.copies.update(local.id!, patch)
        res.copiesFilled++
      }
    }

    // 4) configurações que faltam (ex.: cotação)
    for (const r of settings.filter(alive('settings'))) {
      if (r.uid.startsWith('sync.') || (await db.settings.get(r.uid))) continue
      await db.settings.put({ key: r.uid, value: (r.data as { value: unknown }).value })
      res.settingsAdded++
    }
  })
  return res
}
