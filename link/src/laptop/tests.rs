//! Tests that need the inside of the laptop's connector.
//!
//! A list can be sent with a book that was taken a moment before a machine
//! was removed. From the control socket that moment can't be hit on
//! purpose, so these take the book themselves. The relay, the laptop's
//! folder and the device that plays a machine are the ones the integration
//! tests use.

#[path = "../../tests/common/mod.rs"]
pub(super) mod common;

use common::*;

use crate::list::Kind;

/// Whoever sends the list to everyone does it with the book it took when it
/// began. A machine that was removed since is still in that book, so it is
/// dialled; if it has not heard of its removal, it answers. The connection
/// made that way is closed when the sending is done: the removal has
/// already closed what there was, and would not come by again.
#[tokio::test]
async fn sending_the_list_with_an_older_book_keeps_no_connection_to_a_machine_removed_since() {
    let relay = TestRelay::start().await;
    let laptop = Laptop::new(Some(&relay.cfg)).await;
    let key = new_key();
    let list = laptop
        .enroll(&[("tester@b", key.public(), Kind::Machine)])
        .await;
    let b = StandIn::start(key, &relay.cfg).await;
    let handle = super::start(laptop.dir.clone(), laptop_options())
        .await
        .unwrap();
    let core = handle.core.clone();

    // The book is taken, and in that moment the machine is removed. It
    // said it left, so it is not told.
    let older = core.book();
    let removed = core.remove("tester@b", true).await.map_err(|e| e.words);
    assert_eq!(removed, Ok(Vec::new()));
    assert!(b.lists().is_empty());

    // The older book still names it, and it answers.
    let pending = core.push_all(&older, None).await;
    assert!(pending.is_empty(), "{pending:?}");
    assert_eq!(b.lists(), std::slice::from_ref(&list.envelope));

    // Nothing of it is kept.
    let net = core.net().unwrap();
    assert!(!net.conns.info(&b.id).connected);
    wait_for("the connection to the removed machine to end", || async {
        b.open() == 0
    })
    .await;
    handle.stop().await;
    b.stop().await;
}
