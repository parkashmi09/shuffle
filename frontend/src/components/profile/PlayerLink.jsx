import { isHiddenName, openProfile } from "../../lib/playerProfile";

/** A player's name that opens their public profile; plain text without an id, "Hidden" for a masked name. */
export default function PlayerLink({ id, name }) {
  if (isHiddenName(name)) return <span>Hidden</span>;
  if (id == null) return <span>{name}</span>;
  return (
    <button type="button" title="View profile" className="ButtonVariants_root ButtonVariants_buttonHeightAuto ButtonVariants_link" onClick={() => openProfile(id)}>
      <span className="ButtonVariants_buttonContent">{name}</span>
    </button>
  );
}
