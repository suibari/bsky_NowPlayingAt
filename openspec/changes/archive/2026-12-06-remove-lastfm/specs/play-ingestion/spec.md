# Spec Delta

## REMOVED Requirements

### Requirement: ジャンルタグの付与
**Reason**: Last.fm のタグ API が使えなくなった。teal の再生にはジャンルを入れる項目がないため、取り込み時に再生へジャンルを付与する方式をやめる。
**Migration**: ジャンルはアーティスト単位でサービス側にキャッシュし、集計時に補完する(`play-history` の「ジャケット画像とジャンルの補完」)。取得元は MusicBrainz を主とし、見つからなければ Discogs で補う。
