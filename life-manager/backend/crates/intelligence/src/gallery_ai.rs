//! Prompts of the character gallery's image generations (sent through the game generator,
//! `game_ai::MonsterGenerator::generate_image`, which shares `NANOBANANA_DAILY_LIMIT`).
//!
//! A character is drawn in eight images: the reference (the base: full body, 3/4 isometric view
//! facing south-east), a detailed bust for the portrait, and six poses; the portrait and the poses
//! attach the reference and ask for the SAME character. Every prompt asks for a flat magenta
//! (#FF00FF) chroma-key background, like the monster prompts, so the pixelator can cut it out.

use hermes_domain::{
    GalleryJobParams, GalleryKind, GalleryPose, KnightArchetype, KnightGender, VisitorLook,
};

/// What every character image must look like.
const CHARACTER_RULES: &str = "One character only, centered with a small margin, on a plain flat \
solid magenta (#FF00FF) background, a chroma-key color: use no magenta or pink anywhere on the \
character. No text, no letters, no border, no frame, no scenery, no floor, no cast shadow. Keep a \
clean, readable silhouette with a dark outline, so it still reads when shrunk to a 48x48 pixel \
sprite.";

const FACING_SE: &str = "3/4 isometric view facing south-east (turned toward the bottom-right of \
the image, the face visible)";
const FACING_NE: &str = "3/4 isometric view facing north-east (turned away from the viewer toward \
the top-right of the image, seen from behind)";

pub const ARCHETYPES: [KnightArchetype; 5] = [
    KnightArchetype::Paladin,
    KnightArchetype::Vanguard,
    KnightArchetype::LoreWarden,
    KnightArchetype::Inquisitor,
    KnightArchetype::Artificer,
];

pub const VISITOR_LOOKS: [VisitorLook; 4] = [
    VisitorLook::Traveler,
    VisitorLook::Courier,
    VisitorLook::Scribe,
    VisitorLook::Pilgrim,
];

/// `paladin`, `lore_warden`, ...
pub fn archetype_key(a: KnightArchetype) -> &'static str {
    match a {
        KnightArchetype::Paladin => "paladin",
        KnightArchetype::Vanguard => "vanguard",
        KnightArchetype::LoreWarden => "lore_warden",
        KnightArchetype::Inquisitor => "inquisitor",
        KnightArchetype::Artificer => "artificer",
    }
}

pub fn archetype_label(a: KnightArchetype) -> &'static str {
    match a {
        KnightArchetype::Paladin => "Paladin",
        KnightArchetype::Vanguard => "Vanguard",
        KnightArchetype::LoreWarden => "Lore Warden",
        KnightArchetype::Inquisitor => "Inquisitor",
        KnightArchetype::Artificer => "Artificer",
    }
}

/// The outfit of each archetype (the code-drawn placeholders' kit, described).
fn archetype_outfit(a: KnightArchetype) -> &'static str {
    match a {
        KnightArchetype::Paladin => {
            "a holy paladin knight in gleaming plate armour with a plumed helm, a tabard, a mace and \
             a kite shield"
        }
        KnightArchetype::Vanguard => {
            "a bold vanguard warrior in leather and chain armour with a horned helm, a spear and a \
             round shield"
        }
        KnightArchetype::LoreWarden => {
            "a scholarly lore warden mage in a hooded robe over light armour, holding a staff and \
             an open spell book"
        }
        KnightArchetype::Inquisitor => {
            "a stern inquisitor in a long coat with a wide-brimmed hat, a sword and a lantern"
        }
        KnightArchetype::Artificer => {
            "an inventive artificer engineer in a leather apron over light armour with goggles, a \
             big wrench and a backpack of brass gadgets"
        }
    }
}

/// `traveler`, `courier`, ...
pub fn look_key(l: VisitorLook) -> &'static str {
    match l {
        VisitorLook::Traveler => "traveler",
        VisitorLook::Courier => "courier",
        VisitorLook::Scribe => "scribe",
        VisitorLook::Pilgrim => "pilgrim",
    }
}

pub fn look_label(l: VisitorLook) -> &'static str {
    match l {
        VisitorLook::Traveler => "Traveler",
        VisitorLook::Courier => "Courier",
        VisitorLook::Scribe => "Scribe",
        VisitorLook::Pilgrim => "Pilgrim",
    }
}

fn look_outfit(l: VisitorLook) -> &'static str {
    match l {
        VisitorLook::Traveler => {
            "a weary traveler in a hooded cowl and a long travelling cloak with a bedroll on the back"
        }
        VisitorLook::Courier => {
            "a quick courier in a cap and a short tunic, carrying a sealed letter, a small messenger \
             bird on the shoulder"
        }
        VisitorLook::Scribe => {
            "a studious scribe in scholar robes holding a quill and a rolled scroll"
        }
        VisitorLook::Pilgrim => "a calm pilgrim in a simple hooded robe leaning on a wooden staff",
    }
}

fn gender_word(g: KnightGender) -> &'static str {
    match g {
        KnightGender::Male => "male",
        KnightGender::Female => "female",
    }
}

/// The text without surrounding blanks and a trailing period (the template adds its own).
fn clean(text: &str) -> &str {
    text.trim().trim_end_matches('.').trim_end()
}

/// Who is drawn: gender, archetype or look, outfit, crest colour.
pub fn subject(params: &GalleryJobParams) -> String {
    let gender = gender_word(params.gender);
    let mut out = match params.kind {
        GalleryKind::Knight => {
            let a = params.archetype.unwrap_or(KnightArchetype::Paladin);
            format!("a {gender} guild knight, {}", archetype_outfit(a))
        }
        GalleryKind::Visitor => {
            let l = params.look.unwrap_or(VisitorLook::Traveler);
            format!("a {gender} tavern visitor, {}", look_outfit(l))
        }
    };
    if let Some(crest) = params.crest_color.as_deref() {
        let accents = match params.kind {
            GalleryKind::Knight => "tabard, cape, plume or trim",
            GalleryKind::Visitor => "scarf, sash or trim",
        };
        out.push_str(&format!(
            "; the accents ({accents}) are in the crest colour {crest}"
        ));
    }
    out
}

fn style(kind: GalleryKind) -> &'static str {
    match kind {
        GalleryKind::Knight => {
            "highly detailed chibi fantasy pixel-art hero, ornate armour and outfit, vivid palette, \
             dark outline, dynamic pose"
        }
        GalleryKind::Visitor => {
            "highly detailed chibi fantasy pixel-art character, detailed outfit, vivid palette, dark \
             outline, lively pose"
        }
    }
}

fn notes(params: &GalleryJobParams, extra: Option<&str>) -> String {
    let mut out = String::new();
    for text in [params.style_notes.as_deref(), extra]
        .into_iter()
        .flatten()
        .map(clean)
        .filter(|t| !t.is_empty())
    {
        out.push_str(&format!(" Also: {text}."));
    }
    out
}

/// The reference (base): the whole character standing, facing south-east.
pub fn reference_prompt(params: &GalleryJobParams) -> String {
    format!(
        "Draw {}. Style: {}; {FACING_SE}, standing, full body from head to feet.{} {CHARACTER_RULES}",
        subject(params),
        style(params.kind),
        notes(params, None)
    )
}

/// The portrait: a detailed bust of the character in the attached reference.
pub fn portrait_prompt(params: &GalleryJobParams, extra: Option<&str>) -> String {
    format!(
        "The attached image shows a character from a fantasy pixel-art game: {}. Draw a detailed \
         bust portrait of the SAME character (the same face, hair, colours, outfit and \
         accessories): head and shoulders, 3/4 view facing south-east, looking at the viewer with \
         a friendly expression, the shoulders reaching the bottom edge of the image. Style: highly \
         detailed chibi fantasy pixel art, vivid palette, dark outline.{} {}",
        subject(params),
        notes(params, extra),
        CHARACTER_RULES.replace("48x48 pixel sprite", "96x96 pixel portrait")
    )
}

/// What the character does in `pose`, and which way it faces.
fn pose_direction(pose: GalleryPose, kind: GalleryKind) -> (&'static str, &'static str) {
    match pose {
        GalleryPose::WalkSe => (
            "walking toward the viewer: mid-stride, one leg forward, the arms swinging",
            FACING_SE,
        ),
        GalleryPose::WalkNe => (
            "walking away from the viewer: mid-stride, one leg forward, the back turned to us",
            FACING_NE,
        ),
        GalleryPose::Work => (
            match kind {
                GalleryKind::Knight => {
                    "busy working with both hands at the tools of their trade (hammering, writing \
                     or tinkering), leaning slightly forward"
                }
                GalleryKind::Visitor => {
                    "busy with both hands (reading a letter, writing or counting coins), leaning \
                     slightly forward"
                }
            },
            FACING_SE,
        ),
        GalleryPose::Kneel => (
            "kneeling on one knee in prayer before an altar, the head bowed, the hands clasped",
            FACING_NE,
        ),
        GalleryPose::Sleep => (
            "lying asleep on their back, eyes closed, relaxed, the body horizontal with the head on \
             the left",
            "3/4 isometric view from above",
        ),
        GalleryPose::Victory => (
            "celebrating a victory: a small joyful jump with one fist or the weapon raised high",
            FACING_SE,
        ),
    }
}

/// A pose of the character in the attached reference.
pub fn pose_prompt(params: &GalleryJobParams, pose: GalleryPose, extra: Option<&str>) -> String {
    let (direction, facing) = pose_direction(pose, params.kind);
    format!(
        "The attached image shows a character from a fantasy pixel-art game: {}. Draw the SAME \
         character (the same colours, proportions, outfit, outline and details, the same size in \
         the frame) {direction}. Style: {}; {facing}, full body.{} {CHARACTER_RULES}",
        subject(params),
        style(params.kind),
        notes(params, extra)
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use hermes_domain::{GalleryGenderChoice, GalleryPixelParams};

    fn params(kind: GalleryKind) -> GalleryJobParams {
        GalleryJobParams {
            kind,
            archetype: (kind == GalleryKind::Knight).then_some(KnightArchetype::LoreWarden),
            look: (kind == GalleryKind::Visitor).then_some(VisitorLook::Courier),
            gender: KnightGender::Female,
            requested_gender: GalleryGenderChoice::Mixed,
            style_notes: Some("  silver hair.  ".into()),
            crest_color: Some("#3366CC".into()),
            assign_to_agent_id: None,
            pixelation: GalleryPixelParams::default(),
        }
    }

    #[test]
    fn prompts_name_the_character_the_view_and_the_chroma_key() {
        let knight = params(GalleryKind::Knight);
        let p = reference_prompt(&knight);
        for part in [
            "a female guild knight",
            "lore warden",
            "crest colour #3366CC",
            "highly detailed chibi fantasy pixel-art hero",
            "facing south-east",
            "solid magenta (#FF00FF)",
            "no magenta or pink anywhere",
            "48x48",
            "Also: silver hair.",
        ] {
            assert!(p.contains(part), "missing {part:?}: {p}");
        }

        let portrait = portrait_prompt(&knight, None);
        assert!(portrait.contains("bust portrait of the SAME character"));
        assert!(portrait.contains("96x96 pixel portrait"));

        let walk_ne = pose_prompt(&knight, GalleryPose::WalkNe, Some("cape flowing"));
        assert!(walk_ne.contains("SAME"));
        assert!(walk_ne.contains("facing north-east"));
        assert!(walk_ne.ends_with("sprite.") && walk_ne.contains("Also: cape flowing."));
        assert!(pose_prompt(&knight, GalleryPose::Kneel, None).contains("facing north-east"));
        for pose in [GalleryPose::WalkSe, GalleryPose::Work, GalleryPose::Victory] {
            assert!(pose_prompt(&knight, pose, None).contains("facing south-east"));
        }

        let visitor = params(GalleryKind::Visitor);
        let v = reference_prompt(&visitor);
        assert!(v.contains("tavern visitor") && v.contains("courier"), "{v}");
        assert!(v.contains("scarf, sash or trim"));
        assert!(!v.contains("ornate armour"));
        assert!(pose_prompt(&visitor, GalleryPose::Work, None).contains("counting coins"));
    }

    #[test]
    fn keys_and_labels() {
        assert_eq!(
            ARCHETYPES.map(archetype_key),
            [
                "paladin",
                "vanguard",
                "lore_warden",
                "inquisitor",
                "artificer"
            ]
        );
        assert_eq!(archetype_label(KnightArchetype::LoreWarden), "Lore Warden");
        assert_eq!(
            VISITOR_LOOKS.map(look_key),
            ["traveler", "courier", "scribe", "pilgrim"]
        );
        assert_eq!(look_label(VisitorLook::Pilgrim), "Pilgrim");
    }
}
