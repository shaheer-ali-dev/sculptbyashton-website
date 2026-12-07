import { useNavigation } from "@react-navigation/native";
import { LinearGradient } from "expo-linear-gradient";
import { useRouter } from "expo-router";
import { useEffect, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  Image,
  KeyboardAvoidingView,
  Modal,
  Platform,
  RefreshControl,
  SafeAreaView,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Post, usePostStore } from "../../../store/usePostStore";

const BASE_URL = "https://api.sculptbyashton.com";

/* ── build full image URL from imageUrl field ─────────────── */
const buildImageUri = (imageUrl?: string) => {
  console.log(imageUrl)
  
  if (!imageUrl) return null;
  if (imageUrl.startsWith("http")) return imageUrl;
  return `${BASE_URL}${imageUrl}`;
};

/* ── build avatar URL from user.avatar field ──────────────── */
const buildAvatarUri = (post: Post) => {
  console.log("USER:", post.user);
console.log("AVATAR:", post.user?.avatar);
  if (post.user?.avatar) {
    const av = post.user.avatar;
    return av.startsWith("http") ? av : `${BASE_URL}${av}`;
  }
  const name = encodeURIComponent(
    [post.user?.firstName, post.user?.lastName].filter(Boolean).join(" ") || "U"
  );
  return `https://ui-avatars.com/api/?name=${name}&background=111111&color=ffffff&size=100`;
};

/* ── time ago helper ──────────────────────────────────────── */
const timeAgo = (dateStr?: string): string => {
  if (!dateStr) return "";
  const diff = (Date.now() - new Date(dateStr).getTime()) / 1000;
  if (diff < 60)    return "just now";
  if (diff < 3600)  return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
};

/* ════════════════════════════════════════════════════════════
   POST ITEM COMPONENT - DISPLAYS IN FEED WITH THUMBNAIL
════════════════════════════════════════════════════════════ */
function PostItem({ post, onPress }: { post: Post; onPress: () => void }) {
  const imageUri = buildImageUri(post.imageUrl);
  const avatarUri = buildAvatarUri(post);
  const authorName =
    [post.user?.firstName, post.user?.lastName].filter(Boolean).join(" ") || "User";

  return (
    <TouchableOpacity 
      style={p.card} 
      onPress={onPress}
      activeOpacity={0.7}
    >
      {/* Left side: Avatar + Info */}
      <View style={p.leftSection}>
        <Image source={{ uri: avatarUri }} style={p.avatar} />
        <View style={p.textSection}>
          <Text style={p.authorName} numberOfLines={1}>
            {authorName}
          </Text>
          <Text style={p.timeAgo}>{timeAgo(post.createdAt)}</Text>
          
          {post.title ? (
            <Text style={p.title} numberOfLines={2}>
              {post.title}
            </Text>
          ) : null}
          
          {post.description ? (
            <Text style={p.description} numberOfLines={2}>
              {post.description}
            </Text>
          ) : null}

          {/* Likes count */}
          {post.likes && post.likes.length > 0 && (
            <View style={p.likesRow}>
              <Text style={p.likesText}>❤️ {post.likes.length}</Text>
            </View>
          )}
        </View>
      </View>

      {/* Right side: Thumbnail image */}
      {imageUri ? (
        <Image 
          source={{ uri: imageUri }} 
          style={p.thumbnail}
          resizeMode="cover"
        />
      ) : (
        <View style={p.noImageThumb}>
          <Text style={p.noImageEmoji}>📝</Text>
        </View>
      )}
    </TouchableOpacity>
  );
}

/* ════════════════════════════════════════════════════════════
   FULLSCREEN POST MODAL
   Uses exact Post model fields: user, imageUrl, title, description, likes
   NOW WRAPPED IN KeyboardAvoidingView for proper keyboard handling
════════════════════════════════════════════════════════════ */
function PostModal({ post, onClose }: { post: Post; onClose: () => void }) {
  const insets = useSafeAreaInsets(); // ← safe area hook for modal
  
  /* Reactive dimensions inside modal */
  const { width: W, height: H } = useWindowDimensions();
  const imageHeight = Math.round(H * 0.45);
  const noImgHeight = Math.round(H * 0.4);
  const sheetMinH   = Math.round(H * 0.5);

  const imageUri   = buildImageUri(post.imageUrl);
  const avatarUri  = buildAvatarUri(post);
  const authorName =
    [post.user?.firstName, post.user?.lastName].filter(Boolean).join(" ") || "User";

  return (
    <Modal visible animationType="slide" statusBarTranslucent>
      <StatusBar barStyle="light-content" />
      <KeyboardAvoidingView
        style={m.kavContainer}
        behavior={Platform.OS === "ios" ? "padding" : "height"}
        keyboardVerticalOffset={Platform.OS === "ios" ? insets.bottom + 10 : 0}
        enabled={true}
      >
        <View style={m.container}>

          {/* ── Floating close button with safe area top padding ── */}
          <TouchableOpacity 
            style={[m.closeBtn, { top: Math.max(insets.top + 10, 50) }]} 
            onPress={onClose} 
            activeOpacity={0.85}
          >
            <Text style={m.closeBtnText}>✕</Text>
          </TouchableOpacity>

          <ScrollView 
            showsVerticalScrollIndicator={false} 
            bounces={false}
            contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 20) }}
          >

            {/* ── Full-width image (post.imageUrl) ── */}
            {imageUri ? (
              <View style={[m.imageWrapper, { height: imageHeight }]}>
                <Image
                  source={{ uri: imageUri }}
                  style={m.fullImage}
                  resizeMode="contain"
                />
              </View>
            ) : (
              <View style={[m.noImagePlaceholder, { width: W, height: noImgHeight }]}>
                <Text style={m.noImageEmoji}>📝</Text>
              </View>
            )}

            {/* ── White sheet slides up over image ── */}
            <View style={[m.sheet, { minHeight: sheetMinH }]}>

              {/* Author row */}
              <View style={m.authorRow}>
                <Image source={{ uri: avatarUri }} style={m.authorAvatar} />
                <View style={{ flex: 1 }}>
                  <Text style={m.authorName}>{authorName}</Text>
                  <Text style={m.postTime}>{timeAgo(post.createdAt)}</Text>
                </View>
                {/* Likes count from post.likes array */}
                {post.likes && post.likes.length > 0 && (
                  <View style={m.likesBadge}>
                    <Text style={m.likesBadgeText}>❤️ {post.likes.length}</Text>
                  </View>
                )}
              </View>

              {/* Title (post.title) */}
              {post.title ? (
                <Text style={m.postTitle}>{post.title}</Text>
              ) : null}

              {/* Description (post.description) */}
              {post.description ? (
                <Text style={m.postDescription}>{post.description}</Text>
              ) : null}

              <View style={{ height: 60 }} />
            </View>
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

/* ════════════════════════════════════════════════════════════
   FEED SCREEN
════════════════════════════════════════════════════════════ */
export default function FeedScreen() {
  const insets = useSafeAreaInsets(); // ← safe area hook
  const navigation = useNavigation<any>();
  const router = useRouter();
  const [selectedPost, setSelectedPost] = useState<Post | null>(null);

  /* Reactive dimensions */
  const { width } = useWindowDimensions();
  const isWide  = width >= 640;
  const hPad    = isWide ? Math.max(16, (width - 680) / 2) : 0;

  /* ── Real API via usePostStore (unchanged) ── */
  const posts     = usePostStore(s => s.posts);
  const loading   = usePostStore(s => s.loading);
  const fetchFeed = usePostStore(s => s.fetchFeed);

  useEffect(() => { fetchFeed(); }, [fetchFeed]);

  /* Loading */
  if (loading && posts.length === 0) {
    return (
      <LinearGradient
        colors={["#000000", "#555555", "#ffffff"]}
        locations={[0, 0.5, 1]}
        start={{x:0.5, y:0}}
        end={{x:0.5, y:1}}
        style={s.container}
      >
        <View style={s.center}>
          <ActivityIndicator size="large" color="#111" />
        </View>
      </LinearGradient>
    );
  }

  return (
    <LinearGradient
      colors={["#000000", "#555555", "#ffffff"]}
      locations={[0, 0.5, 1]}
      start={{x:0.5, y:0}}
      end={{x:0.5, y:1}}
      style={s.container}
    >
      <SafeAreaView style={s.safe} edges={['top', 'bottom']}>

        {/* Top bar with safe area padding */}
        <View style={[
          s.topBar, 
          { 
            paddingHorizontal: isWide ? hPad + 16 : 16,
            paddingTop: Math.max(insets.top, 8)
          }
        ]}>
          <Text style={s.topBarTitle}>Feed</Text>
          <TouchableOpacity
            style={s.newPostBtn}
            onPress={() => router.push("/pages/client/createPostScreen")}
            activeOpacity={0.85}
          >
            <Text style={s.newPostBtnText}>＋ Post</Text>
          </TouchableOpacity>
        </View>

        {/* Posts list — PostItem renders the card row with thumbnail */}
        <FlatList
          data={posts}
          extraData={posts}
          keyExtractor={item => item._id}
          renderItem={({ item }) => (
            <PostItem
              post={item}
              onPress={() => setSelectedPost(item)}
            />
          )}
          refreshControl={
            <RefreshControl
              refreshing={loading}
              onRefresh={fetchFeed}
              tintColor="#111"
              colors={["#111"]}
            />
          }
          showsVerticalScrollIndicator={false}
          contentContainerStyle={[
            s.listContent, 
            { 
              paddingHorizontal: isWide ? hPad : 0,
              paddingBottom: Math.max(insets.bottom, 40)
            }
          ]}
          ItemSeparatorComponent={() => <View style={s.separator} />}
          ListEmptyComponent={
            <View style={s.emptyWrap}>
              <Text style={s.emptyEmoji}>📸</Text>
              <Text style={s.emptyTitle}>No posts yet</Text>
              <Text style={s.emptySub}>Be the first to share something!</Text>
            </View>
          }
        />

      </SafeAreaView>

      {/* Fullscreen modal — shown when a post is tapped */}
      {selectedPost && (
        <PostModal
          post={selectedPost}
          onClose={() => setSelectedPost(null)}
        />
      )}

    </LinearGradient>
  );
}

/* ─── Feed styles ─────────────────────────────────────────── */
const WHITE   = "#ffffff";
const BLACK   = "#111111";
const GRAY200 = "#e8e8e8";
const GRAY500 = "#737373";

const s = StyleSheet.create({
  container: { flex: 1 },
  safe:      { flex: 1 },
  center:    { flex: 1, justifyContent: "center", alignItems: "center" },

  topBar: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingBottom: 8,
  },
  topBarTitle: {
    fontSize: 26,
    fontWeight: "800",
    color: BLACK,
    letterSpacing: -0.5,
    fontFamily: "Lato-Regular",
  },
  newPostBtn: {
    backgroundColor: BLACK,
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 20,
  },
  newPostBtnText: {
    color: WHITE,
    fontWeight: "700",
    fontSize: 13,
    fontFamily: "Lato-Regular",
  },

  separator:   { height: 1, backgroundColor: GRAY200 },
  listContent: { },

  emptyWrap:  { paddingTop: 80, alignItems: "center", gap: 8 },
  emptyEmoji: { fontSize: 48, marginBottom: 8 },
  emptyTitle: { fontSize: 18, fontWeight: "700", color: BLACK, fontFamily: "System" },
  emptySub:   { fontSize: 14, color: GRAY500, fontFamily: "System" },
});

/* ─── PostItem (Feed Card) styles ────────────────────────── */
const p = StyleSheet.create({
  card: {
    flexDirection: "row",
    padding: 16,
    backgroundColor: WHITE,
    gap: 12,
  },
  leftSection: {
    flex: 1,
    flexDirection: "row",
    gap: 12,
  },
  avatar: {
    width: 42,
    height: 42,
    borderRadius: 21,
    backgroundColor: "#e5e5e5",
  },
  textSection: {
    flex: 1,
    gap: 4,
  },
  authorName: {
    fontSize: 14,
    fontWeight: "700",
    color: BLACK,
    fontFamily: "Lato-Regular",
  },
  timeAgo: {
    fontSize: 11,
    color: GRAY500,
    fontFamily: "Lato-Regular",
  },
  title: {
    fontSize: 15,
    fontWeight: "700",
    color: BLACK,
    marginTop: 4,
    fontFamily: "Lato-Regular",
    lineHeight: 20,
  },
  description: {
    fontSize: 13,
    color: "#555555",
    lineHeight: 18,
    fontFamily: "Lato-Regular",
  },
  likesRow: {
    marginTop: 6,
  },
  likesText: {
    fontSize: 12,
    color: "#e11d48",
    fontWeight: "600",
  },

  /* Thumbnail on the right */
  thumbnail: {
    width: 90,
    height: 90,
    borderRadius: 12,
    backgroundColor: "#e5e5e5",
  },
  noImageThumb: {
    width: 90,
    height: 90,
    borderRadius: 12,
    backgroundColor: "#f5f5f5",
    justifyContent: "center",
    alignItems: "center",
  },
  noImageEmoji: {
    fontSize: 28,
  },
});

/* ─── Modal styles ────────────────────────────────────────── */
const m = StyleSheet.create({
  kavContainer: {
    flex: 1,
  },
  
  container: {
    flex: 1,
    backgroundColor: BLACK,
  },

  closeBtn: {
    position: "absolute",
    right: 18,
    zIndex: 99,
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: "rgba(0,0,0,0.55)",
    justifyContent: "center",
    alignItems: "center",
  },
  closeBtnText: { color: WHITE, fontSize: 15, fontWeight: "700" },

  noImagePlaceholder: {
    backgroundColor: "#1c1c1c",
    justifyContent: "center",
    alignItems: "center",
  },
  noImageEmoji: { fontSize: 52 },

  imageWrapper: {
    width: "100%",
    backgroundColor: "#000",
    justifyContent: "center",
    alignItems: "center",
  },
  fullImage: {
    width: "100%",
    height: "100%",
  },

  sheet: {
    backgroundColor: WHITE,
    borderTopLeftRadius: 26,
    borderTopRightRadius: 26,
    marginTop: -26,
    paddingTop: 24,
    paddingHorizontal: 20,
  },

  authorRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    marginBottom: 18,
  },
  authorAvatar: {
    width: 46,
    height: 46,
    borderRadius: 23,
    backgroundColor: "#e5e5e5",
    borderWidth: 2,
    borderColor: "#ebebeb",
  },
  authorName: {
    fontSize: 15,
    fontWeight: "700",
    color: BLACK,
    fontFamily: "Lato-Regular",
  },
  postTime: {
    fontSize: 12,
    color: GRAY500,
    marginTop: 2,
    fontFamily: "Lato-Regular",
  },
  likesBadge: {
    backgroundColor: "#fff0f3",
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 20,
  },
  likesBadgeText: {
    fontSize: 13,
    fontWeight: "600",
    color: "#e11d48",
  },

  postTitle: {
    fontSize: 22,
    fontWeight: "800",
    color: BLACK,
    letterSpacing: -0.4,
    fontFamily: "Lato-Regular",
    marginBottom: 10,
    lineHeight: 28,
  },

  postDescription: {
    fontSize: 15,
    color: "#333333",
    lineHeight: 24,
    fontFamily: "Lato-Regular",
  },
});