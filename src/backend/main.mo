import Text "mo:core/Text";
import Map "mo:core/Map";
import Array "mo:core/Array";
import Runtime "mo:core/Runtime";
import Time "mo:core/Time";
import Blob "mo:core/Blob";
import Nat8 "mo:core/Nat8";
import Nat "mo:core/Nat";
import Sha256 "mo:sha2/Sha256";
import MixinViews "mo:caffeineai-data-viewer/MixinViews";

actor {
  include MixinViews();

  type ChatId = Text;
  type InviteToken = Text;
  type GroupId = Text;

  type Chat = {
    id : ChatId;
    encryptedMessages : [EncryptedMessage];
    participants : [Text];
    inviteToken : InviteToken;
    linkUsed : Bool;
    createdAt : Int;
  };

  type EncryptedMessage = {
    id : Text;
    ciphertext : Text;
    senderId : Text;
    timestamp : Int;
  };

  type Group = {
    id : GroupId;
    name : Text;
    inviteToken : InviteToken;
    participants : [Text];
    messages : [GroupMessage];
    createdAt : Int;
  };

  type GroupMessage = {
    id : Text;
    content : Text;
    senderId : Text;
    timestamp : Int;
  };

  let chatMap = Map.empty<ChatId, Chat>();
  let groupMap = Map.empty<GroupId, Group>();

  // Monotonic counter for internal message ids (unique, not secret).
  var nextId : Nat = 0;

  // Management canister – source of secure on-chain randomness.
  let Management = actor "aaaaa-aa" : actor {
    raw_rand : () -> async Blob;
  };

  // --- ID helpers ---

  func nibble(n : Nat) : Text {
    switch (n) {
      case 0 { "0" };
      case 1 { "1" };
      case 2 { "2" };
      case 3 { "3" };
      case 4 { "4" };
      case 5 { "5" };
      case 6 { "6" };
      case 7 { "7" };
      case 8 { "8" };
      case 9 { "9" };
      case 10 { "a" };
      case 11 { "b" };
      case 12 { "c" };
      case 13 { "d" };
      case 14 { "e" };
      case _ { "f" };
    };
  };

  func byteHex(b : Nat8) : Text {
    let v = Nat8.toNat(b);
    nibble(v / 16) # nibble(v % 16);
  };

  func bytesToHex(bytes : [Nat8], start : Nat, len : Nat) : Text {
    var out = "";
    var i = start;
    while (i < start + len) {
      out := out # byteHex(bytes[i]);
      i += 1;
    };
    out;
  };

  // Two independent unguessable 128-bit hex tokens from one 32-byte rand.
  func freshIds() : async (Text, Text) {
    let entropy = await Management.raw_rand();
    let bytes = Blob.toArray(entropy);
    let n = bytes.size();
    if (n >= 32) {
      (bytesToHex(bytes, 0, 16), bytesToHex(bytes, 16, 16));
    } else {
      nextId += 1;
      let suffix = Nat.toText(nextId);
      (bytesToHex(bytes, 0, n) # "a" # suffix, bytesToHex(bytes, 0, n) # "b" # suffix);
    };
  };

  func freshMsgId() : Text {
    nextId += 1;
    Nat.toText(nextId);
  };

  // One-way hash of an invite token. Only this hash is ever stored, so the
  // auto-generated data-viewer (__chatMap/__groupMap) leaks unusable hashes
  // instead of working tokens. The raw token lives only in the invite URL.
  func hashToken(raw : Text) : Text {
    let digest = Sha256.fromBlob(#sha256, Text.encodeUtf8(raw));
    bytesToHex(Blob.toArray(digest), 0, 32);
  };

  // --- 1:1 chat ---

  public shared ({ caller }) func createChat(username : Text) : async (ChatId, InviteToken) {
    let (chatId, rawToken) = await freshIds();
    let chat : Chat = {
      id = chatId;
      encryptedMessages = [];
      participants = [username];
      inviteToken = hashToken(rawToken);
      linkUsed = false;
      createdAt = Time.now();
    };
    chatMap.add(chatId, chat);
    (chatId, rawToken);
  };

  public shared ({ caller }) func joinChat(inviteToken : InviteToken, username : Text) : async ChatId {
    let tokenHash = hashToken(inviteToken);
    var chatFound : ?Chat = null;
    for ((_, chat) in chatMap.entries()) {
      if (chat.inviteToken == tokenHash) { chatFound := ?chat };
    };

    switch (chatFound) {
      case (null) { Runtime.trap("Invalid invite token") };
      case (?chat) {
        if (chat.linkUsed) { Runtime.trap("Invite token already used") };
        let updatedChat : Chat = {
          chat with
          participants = chat.participants.concat([username]);
          linkUsed = true;
        };
        chatMap.add(chat.id, updatedChat);
        chat.id;
      };
    };
  };

  public shared ({ caller }) func sendMessage(chatId : ChatId, username : Text, ciphertext : Text) : async () {
    switch (chatMap.get(chatId)) {
      case (null) { Runtime.trap("Chat not found") };
      case (?chat) {
        let isParticipant = chat.participants.find(func(p) { p == username });
        switch (isParticipant) {
          case (null) { Runtime.trap("User not a participant") };
          case (?_) {
            let newMessage : EncryptedMessage = {
              id = freshMsgId();
              ciphertext;
              senderId = username;
              timestamp = Time.now();
            };
            let updatedMessages = chat.encryptedMessages.concat([newMessage]);
            let updatedChat : Chat = { chat with encryptedMessages = updatedMessages };
            chatMap.add(chatId, updatedChat);
          };
        };
      };
    };
  };

  public shared ({ caller }) func getMessages(chatId : ChatId, username : Text) : async [EncryptedMessage] {
    switch (chatMap.get(chatId)) {
      case (null) { Runtime.trap("Chat not found") };
      case (?chat) {
        if (chat.participants.find(func(p) { p == username }) != null) {
          chat.encryptedMessages;
        } else {
          Runtime.trap("User not a participant");
        };
      };
    };
  };

  // Incremental fetch: returns only messages at or after `fromIndex`.
  // Messages are append-only, so the client keeps everything below fromIndex
  // locally and polls only the delta. Cheap query call.
  public query ({ caller }) func getMessagesSince(chatId : ChatId, username : Text, fromIndex : Nat) : async [EncryptedMessage] {
    switch (chatMap.get(chatId)) {
      case (null) { Runtime.trap("Chat not found") };
      case (?chat) {
        if (chat.participants.find(func(p) { p == username }) == null) {
          Runtime.trap("User not a participant");
        };
        let msgs = chat.encryptedMessages;
        let total = msgs.size();
        if (fromIndex >= total) { return [] };
        Array.tabulate<EncryptedMessage>(total - fromIndex, func(i) { msgs[fromIndex + i] });
      };
    };
  };

  // Windowed fetch for reverse pagination: returns the slice [offset, offset+limit)
  // together with the current total so the client can page through history.
  public query ({ caller }) func getMessagesRange(chatId : ChatId, username : Text, offset : Nat, limit : Nat) : async {
    messages : [EncryptedMessage];
    total : Nat;
  } {
    switch (chatMap.get(chatId)) {
      case (null) { Runtime.trap("Chat not found") };
      case (?chat) {
        if (chat.participants.find(func(p) { p == username }) == null) {
          Runtime.trap("User not a participant");
        };
        let msgs = chat.encryptedMessages;
        let total = msgs.size();
        if (offset >= total or limit == 0) { return { messages = []; total } };
        let rawEnd = offset + limit;
        let end = if (rawEnd > total) total else rawEnd;
        let count = end - offset;
        let slice = Array.tabulate<EncryptedMessage>(count, func(i) { msgs[offset + i] });
        { messages = slice; total };
      };
    };
  };

  public shared ({ caller }) func getChatInfo(chatId : ChatId, username : Text) : async {
    participants : [Text];
    createdAt : Int;
    messageCount : Nat;
  } {
    switch (chatMap.get(chatId)) {
      case (null) { Runtime.trap("Chat not found") };
      case (?chat) {
        if (chat.participants.find(func(p) { p == username }) != null) {
          {
            participants = chat.participants;
            createdAt = chat.createdAt;
            messageCount = chat.encryptedMessages.size();
          };
        } else {
          Runtime.trap("User not a participant");
        };
      };
    };
  };

  // Leaving a 1:1 chat destroys the whole conversation (all messages included).
  public shared ({ caller }) func leaveChat(chatId : ChatId, username : Text) : async () {
    switch (chatMap.get(chatId)) {
      case (null) { return }; // already gone – idempotent
      case (?chat) {
        if (chat.participants.find(func(p) { p == username }) == null) {
          Runtime.trap("User not a participant");
        };
        chatMap.remove(chatId);
      };
    };
  };

  public query ({ caller }) func checkInviteToken(inviteToken : InviteToken) : async Bool {
    let tokenHash = hashToken(inviteToken);
    for ((_, chat) in chatMap.entries()) {
      if (chat.inviteToken == tokenHash and not chat.linkUsed) {
        return true;
      };
    };
    false;
  };

  // --- Group chat (access via invite token / URL only) ---

  public shared ({ caller }) func createGroup(groupName : Text, username : Text) : async (GroupId, InviteToken) {
    let (groupId, rawToken) = await freshIds();
    let group : Group = {
      id = groupId;
      name = groupName;
      inviteToken = hashToken(rawToken);
      participants = [username];
      messages = [];
      createdAt = Time.now();
    };
    groupMap.add(groupId, group);
    (groupId, rawToken);
  };

  // Idempotent: if user is already a participant, just return the groupId
  public shared ({ caller }) func joinGroup(inviteToken : InviteToken, username : Text) : async GroupId {
    let tokenHash = hashToken(inviteToken);
    var groupFound : ?Group = null;
    for ((_, group) in groupMap.entries()) {
      if (group.inviteToken == tokenHash) { groupFound := ?group };
    };

    switch (groupFound) {
      case (null) { Runtime.trap("Invalid group invite token") };
      case (?group) {
        // If already a participant, just return the id (re-entry support)
        if (group.participants.find(func(p) { p == username }) != null) {
          return group.id;
        };
        let updatedGroup : Group = {
          group with
          participants = group.participants.concat([username]);
        };
        groupMap.add(group.id, updatedGroup);
        group.id;
      };
    };
  };

  public shared ({ caller }) func sendGroupMessage(groupId : GroupId, username : Text, content : Text) : async () {
    switch (groupMap.get(groupId)) {
      case (null) { Runtime.trap("Group not found") };
      case (?group) {
        if (group.participants.find(func(p) { p == username }) == null) {
          Runtime.trap("User not a participant");
        };
        let newMessage : GroupMessage = {
          id = freshMsgId();
          content;
          senderId = username;
          timestamp = Time.now();
        };
        let updatedMessages = group.messages.concat([newMessage]);
        let updatedGroup : Group = { group with messages = updatedMessages };
        groupMap.add(groupId, updatedGroup);
      };
    };
  };

  // Removing the last participant deletes the group entirely.
  public shared ({ caller }) func leaveGroup(groupId : GroupId, username : Text) : async () {
    switch (groupMap.get(groupId)) {
      case (null) { return };
      case (?group) {
        let remaining = group.participants.filter(func(p) { p != username });
        if (remaining.size() == 0) {
          groupMap.remove(groupId);
        } else {
          let updatedGroup : Group = { group with participants = remaining };
          groupMap.add(groupId, updatedGroup);
        };
      };
    };
  };

  public query ({ caller }) func getGroupMessages(groupId : GroupId) : async [GroupMessage] {
    switch (groupMap.get(groupId)) {
      case (null) { Runtime.trap("Group not found") };
      case (?group) { group.messages };
    };
  };

  // Incremental fetch for groups: only messages at or after `fromIndex`.
  public query ({ caller }) func getGroupMessagesSince(groupId : GroupId, fromIndex : Nat) : async [GroupMessage] {
    switch (groupMap.get(groupId)) {
      case (null) { Runtime.trap("Group not found") };
      case (?group) {
        let msgs = group.messages;
        let total = msgs.size();
        if (fromIndex >= total) { return [] };
        Array.tabulate<GroupMessage>(total - fromIndex, func(i) { msgs[fromIndex + i] });
      };
    };
  };

  public query ({ caller }) func getGroupMessagesRange(groupId : GroupId, offset : Nat, limit : Nat) : async {
    messages : [GroupMessage];
    total : Nat;
  } {
    switch (groupMap.get(groupId)) {
      case (null) { Runtime.trap("Group not found") };
      case (?group) {
        let msgs = group.messages;
        let total = msgs.size();
        if (offset >= total or limit == 0) { return { messages = []; total } };
        let rawEnd = offset + limit;
        let end = if (rawEnd > total) total else rawEnd;
        let count = end - offset;
        let slice = Array.tabulate<GroupMessage>(count, func(i) { msgs[offset + i] });
        { messages = slice; total };
      };
    };
  };

  public query ({ caller }) func getGroupInfo(groupId : GroupId) : async {
    name : Text;
    participants : [Text];
    createdAt : Int;
    messageCount : Nat;
  } {
    switch (groupMap.get(groupId)) {
      case (null) { Runtime.trap("Group not found") };
      case (?group) {
        {
          name = group.name;
          participants = group.participants;
          createdAt = group.createdAt;
          messageCount = group.messages.size();
        };
      };
    };
  };

  public query ({ caller }) func getGroupByToken(inviteToken : InviteToken) : async GroupId {
    let tokenHash = hashToken(inviteToken);
    for ((_, group) in groupMap.entries()) {
      if (group.inviteToken == tokenHash) { return group.id };
    };
    Runtime.trap("Group not found for given token");
  };
};
