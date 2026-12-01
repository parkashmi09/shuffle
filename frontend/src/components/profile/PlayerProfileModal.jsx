import { profile as profileApi } from "../../lib/endpoints";
import { avatarSrc } from "../../lib/adapters";
import { useGate } from "../../lib/gates";
import { useApi } from "../../lib/useResource";
import { tierFor } from "../vip/vipTiers";
import VipBadge from "../vip/VipBadge";
import AvatarFace from "../ui/AvatarFace";
import Modal from "../ui/Modal";

const count = (v) => (v == null ? "—" : Number(v).toLocaleString("en-US"));

/**
 * Another player's public profile — `GET /user/profile/:userId/public`, plus their unlocked medals.
 * A player who hides their name or gaming data keeps it hidden here: no name, no figures, no medals.
 */
export default function PlayerProfileModal({ userId, onClose }) {
  const on = useGate();
  const { data: player, loading, error } = useApi(`profile:public:${userId}`, () => profileApi.publicOf(userId));
  const isPrivate = Boolean(player?.usernameHidden || player?.statisticsHidden);
  // Medals sit under the owner's Challenges switch, as on Settings → Account.
  const { data: medals } = useApi(`profile:medals:${userId}`, () => profileApi.medalsOf(userId), {
    enabled: Boolean(player) && !isPrivate && on.ready && on("challenges"),
  });
  const name = player ? (player.usernameHidden ? "Hidden" : player.username || "—") : "Player";
  const tier = tierFor(player && { ...player, name: player.levelName });

  return (
    <Modal onClose={onClose} label="Player profile">
      <div className="RewardStack_root">
        {loading && <p className="RaceInfoModal_text">Loading…</p>}
        {error && <p className="RaceInfoModal_text" role="alert">{error.message || "Could not load this player."}</p>}
        {player && (
          <>
            <div className="UserBadgeBlock_root">
              <div className="UserBadgeBlock_avatarContainer">
                <div className="Avatar_root Avatar_background">
                  <AvatarFace src={player.usernameHidden ? null : avatarSrc(player.avatar)} name={name} />
                </div>
              </div>
              <div className="UserBadgeBlock_badge">
                <h2 className="UserInfoPanel_heading">{name}</h2>
                {on("vip") && <VipBadge icon={tier.icon} label={tier.label} />}
              </div>
            </div>
            <div className="MiniList_root">
              <div className="MiniList_row">
                <span>Joined</span>
                <span>{player.joinedAt ? new Date(player.joinedAt).toLocaleDateString() : "—"}</span>
              </div>
              {player.statisticsHidden ? (
                <span className="MiniList_meta">This player hides their statistics.</span>
              ) : (
                <>
                  <div className="MiniList_row"><span>Total bets</span><span>{count(player.bets)}</span></div>
                  <div className="MiniList_row"><span>Wins</span><span>{count(player.wins)}</span></div>
                </>
              )}
            </div>
            {medals?.medals?.length > 0 && (
              <>
                <p className="MiniList_heading">Medals · {medals.medalCount}</p>
                <div className="MedalStrip_grid">
                  {medals.medals.map((m) => (
                    <div key={m.key} className="MedalStrip_medal MedalStrip_unlocked">
                      <strong>{m.title}</strong>
                      <span>Unlocked {new Date(m.unlockedAt).toLocaleDateString()}</span>
                    </div>
                  ))}
                </div>
              </>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
