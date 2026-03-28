import React, { useState } from "react";
import {
  Home,
  BookOpen,
  Compass,
  Settings,
  Play,
  Headphones,
  Mic,
  ChevronRight,
  ChevronLeft,
  BarChart2,
  Bookmark,
  Share2,
  MoreHorizontal,
  Target, // Added for Sentence Study icon
  Subtitles, // Added for Transcript Study icon
  TextSelect, // Added for Text icon
} from "lucide-react";

/*
  ===========================================================================
  📖 ENGLISH101.AI - DESIGN SYSTEM & ARCHITECTURE GUIDELINES
  ===========================================================================

  【1. 设计哲学 (Design Philosophy)】
  - 内容为王 (Content is King)：界面退居幕后，将所有的视觉焦点和色彩让渡给书籍/播客的“封面 (Cover)”。
  - 万物皆书 (Everything is a Book)：将 Reading、Podcast、Sentence Study 等所有学习模块抽象为统一的“出版物实体”，降低用户认知负担。
  - 极简克制 (Minimalist & Monochrome)：摒弃原有的亮绿色重度工具风，采用类似 iOS Apple Books 的高级黑白灰配色体系。
  - 渐进式展开 (Progressive Disclosure)：通过“首页卡片栈 -> 合集展开 -> 详情页选择模式”的三级视图路由，彻底解决首屏信息过载问题。

  【2. 颜色规范 (Color Palette)】
  [背景 (Backgrounds)]
  - 全局底层环境色：`#F5F5F7` (bg-[#F5F5F7]) - 经典的浅灰背景，提供呼吸空间。
  - 内容承载卡片区：`#FFFFFF` (bg-white) - 纯白，配合大圆角形成实体感。
  - 反色/沉浸式底板：`#1C1C1E` (bg-[#1C1C1E]) - 用于详情页头部、底部移动端导航栏、主按钮。

  [文字 (Typography)]
  - 主标题/强调文字 (Primary)：`#1C1C1E` (text-[#1C1C1E]) - 极高对比度的深黑。
  - 正文/副标题/描述 (Secondary)：`#8E8E93` (text-[#8E8E93]) - 柔和且不刺眼的辅助阅读色。
  - 弱化提示/数据标签 (Tertiary)：`#C7C7CC` (text-[#C7C7CC])。

  [交互与强调色 (Accent & Actions)]
  - 主行动按钮 (Primary Action)：`#1C1C1E` -> 悬浮(Hover)变为 `#000000` (黑)。
  - 边框与柔和分割线 (Borders)：`#E5E5EA` (border-[#E5E5EA])。

  【3. 视觉与排版 (Visual & UI Elements)】
  - 几何圆角：使用超大圆角 `rounded-[2rem]` (合集大容器) 或 `rounded-2xl` / `rounded-xl` (内部书籍封面)。
  - 阴影体系：极其轻微的弥散阴影 `shadow-sm`，仅在 Hover 时加深至 `shadow-md` 或 `shadow-lg` 产生悬浮感。
  - 叠放设计 (Stacked UI)：Collections 封面预览采用 `flex -space-x-8` 的层叠物理效果，极大地节省横向空间并增加点击欲。
  - 物理反馈 (Physical Feedback)：所有按钮点击均带有明显的 `active:scale-95` 按压反馈，卡片 Hover 带有 `-translate-y-1` 上浮。

  【4. 页面路由与模式分流 (View Architecture)】
  - \`home\` 视图：聚焦于“继续学习 (Continue)”和“合集总览卡片栈 (Collections)”。
  - \`collection\` 视图：网格化平铺展示特定合集下的所有内容实体。
  - \`item\` 视图：单个内容的沉浸式详情页。**核心逻辑：在此处进行“学习模式 (Study Modes)”的分流**（如：点击《1984》后，再让用户选择是进行 Immersive Reading 还是 Sentence Mastery）。
  ===========================================================================
*/

const App = () => {
  const [activeTab, setActiveTab] = useState("home");
  const [currentView, setCurrentView] = useState("home");
  const [activeData, setActiveData] = useState(null);

  // Mock Data (Data remains unchanged)
  const continueLearningItems = [
    {
      id: 11,
      title: "Atomic Habits",
      type: "Audiobook",
      author: "James Clear",
      cover:
        "https://images.unsplash.com/photo-1589829085413-56de8ae18c73?q=80&w=400&auto=format&fit=crop",
      progress: 65,
      icon: <Headphones size={12} />,
      description:
        "No matter your goals, Atomic Habits offers a proven framework for improving--every day. James Clear, one of the world's leading experts on habit formation, reveals practical strategies.",
    },
    {
      id: 12,
      title: "Daily Tech News",
      type: "Podcast",
      author: "Tech Daily",
      cover:
        "https://images.unsplash.com/photo-1590602847861-f357a9332bbc?q=80&w=400&auto=format&fit=crop",
      progress: 30,
      icon: <Play size={12} />,
      description:
        "Your daily dose of the latest technology news, trends, and breakthroughs. Stay updated with crisp, 15-minute episodes perfect for your morning commute.",
    },
    {
      id: 13,
      title: "Normal People",
      type: "Reading",
      author: "Sally Rooney",
      cover:
        "https://images.unsplash.com/photo-1512820790803-83ca734da794?q=80&w=400&auto=format&fit=crop",
      progress: 15,
      icon: <BookOpen size={12} />,
      description:
        "At school Connell and Marianne pretend not to know each other. He's popular and well-adjusted, star of the school football team, while she is lonely, proud, and intensely private.",
    },
    {
      id: 14,
      title: "Sapiens",
      type: "Audiobook",
      author: "Yuval Noah Harari",
      cover:
        "https://images.unsplash.com/photo-1532012197267-da84d127e765?q=80&w=400&auto=format&fit=crop",
      progress: 80,
      icon: <Headphones size={12} />,
      description:
        "A brief history of humankind. Earth is 4.5 billion years old. In just a fraction of that time, one species among countless others has conquered it: us.",
    },
    {
      id: 15,
      title: "1984",
      type: "Sentence Study",
      author: "George Orwell",
      cover:
        "https://images.unsplash.com/photo-1541963463532-d68292c34b19?q=80&w=400&auto=format&fit=crop",
      progress: 45,
      icon: <BookOpen size={12} />,
      description:
        "Among the seminal texts of the 20th century, Nineteen Eighty-Four is a rare work that grows more haunting as its futuristic purgatory becomes more real.",
    },
  ];

  const collections = [
    {
      id: "modern_classics",
      title: "Modern Classics",
      description: "Master vocabulary with timeless contemporary stories.",
      items: [
        {
          id: 21,
          title: "A Little Life",
          type: "Reading",
          author: "Hanya Yanagihara",
          cover:
            "https://images.unsplash.com/photo-1589829085413-56de8ae18c73?q=80&w=400&auto=format&fit=crop",
          icon: <BookOpen size={12} />,
          description:
            "A beautifully written, intensely emotional story of four friends navigating life in New York City.",
        },
        {
          id: 22,
          title: "Pachinko",
          type: "Reading",
          author: "Min Jin Lee",
          cover:
            "https://images.unsplash.com/photo-1512820790803-83ca734da794?q=80&w=400&auto=format&fit=crop",
          icon: <BookOpen size={12} />,
          description:
            "A sweeping saga of a Korean family's journey across generations, set in Korea and Japan.",
        },
        {
          id: 23,
          title: "The Goldfinch",
          type: "Reading",
          author: "Donna Tartt",
          cover:
            "https://images.unsplash.com/photo-1532012197267-da84d127e765?q=80&w=400&auto=format&fit=crop",
          icon: <BookOpen size={12} />,
          description:
            "A young boy survives a tragedy and is drawn into the art underworld.",
        },
        {
          id: 24,
          title: "Educated",
          type: "Reading",
          author: "Tara Westover",
          cover:
            "https://images.unsplash.com/photo-1544947950-fa07a98d237f?q=80&w=400&auto=format&fit=crop",
          icon: <BookOpen size={12} />,
          description:
            "An unforgettable memoir about a young girl who, kept out of school, leaves her survivalist family and goes on to earn a PhD.",
        },
      ],
    },
    {
      id: "podcast_spotlight",
      title: "Podcast Spotlight",
      description: "Improve listening skills with synchronized subtitles.",
      items: [
        {
          id: 31,
          title: "The Daily",
          type: "Podcast",
          author: "NYT",
          cover:
            "https://images.unsplash.com/photo-1478737270239-2f02b77fc618?q=80&w=400&auto=format&fit=crop",
          icon: <Play size={12} />,
          description:
            "Twenty minutes a day, five days a week, hosted by Michael Barbaro and Sabrina Tavernise.",
        },
        {
          id: 32,
          title: "How I Built This",
          type: "Podcast",
          author: "NPR",
          cover:
            "https://images.unsplash.com/photo-1559523161-0fc0d6b28f7a?q=80&w=400&auto=format&fit=crop",
          icon: <Play size={12} />,
          description:
            "Guy Raz dives into the stories behind some of the world's best known companies.",
        },
        {
          id: 33,
          title: "Freakonomics",
          type: "Podcast",
          author: "Stephen Dubner",
          cover:
            "https://images.unsplash.com/photo-1505685296765-3a2736de412f?q=80&w=400&auto=format&fit=crop",
          icon: <Play size={12} />,
          description:
            "Discover the hidden side of everything with Stephen J. Dubner.",
        },
      ],
    },
    {
      id: "grammar_essentials",
      title: "Grammar Essentials",
      description: "Clear up your sentence structures through guided readings.",
      items: [
        {
          id: 41,
          title: "Elements of Style",
          type: "Sentence Study",
          author: "William Strunk",
          cover:
            "https://images.unsplash.com/photo-1456953180671-730de089aa14?q=80&w=400&auto=format&fit=crop",
          icon: <BookOpen size={12} />,
          description: "The classic manual of English style.",
        },
        {
          id: 42,
          title: "On Writing Well",
          type: "Sentence Study",
          author: "William Zinsser",
          cover:
            "https://images.unsplash.com/photo-1455390582262-044cdead2708?q=80&w=400&auto=format&fit=crop",
          icon: <BookOpen size={12} />,
          description: "The classic guide to writing nonfiction.",
        },
      ],
    },
  ];

  // Navigation Handlers
  const handleOpenCollection = (collection) => {
    setActiveData(collection);
    setCurrentView("collection");
    window.scrollTo(0, 0);
  };

  const handleOpenItem = (item) => {
    setActiveData(item);
    setCurrentView("item");
    window.scrollTo(0, 0);
  };

  const handleBack = () => {
    if (
      currentView === "item" &&
      activeData &&
      !continueLearningItems.find((i) => i.id === activeData.id)
    ) {
      setCurrentView("collection");
    } else {
      setCurrentView("home");
    }
    if (
      currentView === "collection" ||
      (currentView === "item" &&
        continueLearningItems.find((i) => i.id === activeData.id))
    ) {
      setCurrentView("home");
      setActiveData(null);
    }
    window.scrollTo(0, 0);
  };

  const goHome = () => {
    setCurrentView("home");
    setActiveData(null);
    window.scrollTo(0, 0);
  };

  // --- Sub-Renders ---

  const renderTopNav = (isDetailView = false) => (
    <nav
      className={`hidden lg:flex items-center justify-between px-10 py-5 sticky top-0 z-50 transition-colors ${isDetailView ? "bg-transparent absolute w-full" : "bg-[#F5F5F7]"}`}
    >
      <div className="flex items-center gap-2 cursor-pointer" onClick={goHome}>
        <div className="w-8 h-8 bg-[#1C1C1E] rounded-lg flex items-center justify-center text-white font-bold shadow-md">
          E
        </div>
        {!isDetailView && (
          <span className="text-xl font-bold tracking-tight text-[#1C1C1E]">
            LumoraLingo
          </span>
        )}
      </div>

      {!isDetailView && (
        <div className="flex items-center gap-8 bg-white/80 backdrop-blur-md px-8 py-3 rounded-full shadow-sm border border-white">
          {["Home", "Library", "Discover", "Stats", "Settings"].map((item) => (
            <button
              key={item}
              onClick={() => setActiveTab(item.toLowerCase())}
              className={`text-sm font-medium transition-colors ${activeTab === item.toLowerCase() ? "text-[#1C1C1E] font-bold" : "text-[#8E8E93] hover:text-[#1C1C1E]"}`}
            >
              {item}
            </button>
          ))}
        </div>
      )}

      {isDetailView ? (
        <button
          onClick={handleBack}
          className="flex items-center gap-2 bg-white/80 backdrop-blur-md hover:bg-white text-[#1C1C1E] px-5 py-2.5 rounded-full font-semibold shadow-sm transition-all"
        >
          <ChevronLeft size={18} />
          <span>Back</span>
        </button>
      ) : (
        <div className="flex items-center gap-4">
          <button className="flex items-center gap-2 bg-[#1C1C1E] hover:bg-black text-white px-5 py-2.5 rounded-full font-semibold transition-all hover:scale-105 active:scale-95 shadow-sm shadow-[#E5E5EA]">
            <Mic size={18} />
            <span>Voice Lab</span>
          </button>
          <img
            src="https://images.unsplash.com/photo-1534528741775-53994a69daeb?q=80&w=150&auto=format&fit=crop"
            alt="User"
            className="w-10 h-10 rounded-full border-2 border-white shadow-sm cursor-pointer hover:shadow-md transition-shadow"
          />
        </div>
      )}
    </nav>
  );

  const renderHome = () => (
    <main className="max-w-5xl mx-auto px-5 lg:px-10 pt-8 lg:pt-4 animate-in fade-in slide-in-from-bottom-4 duration-500">
      <div className="mb-12">
        <div className="flex items-center gap-4 mb-6 lg:mb-8">
          <img
            src="https://images.unsplash.com/photo-1534528741775-53994a69daeb?q=80&w=150&auto=format&fit=crop"
            alt="Audrey"
            className="w-12 h-12 lg:hidden rounded-full border-2 border-white shadow-sm"
          />
          <h1 className="text-2xl lg:text-4xl font-bold tracking-tight text-[#1C1C1E]">
            Hi Audrey, pick up where you left off.
          </h1>
        </div>

        <div className="flex overflow-x-auto gap-5 pb-4 -mx-2 px-2 snap-x hide-scrollbar">
          {continueLearningItems.map((item) => (
            <div
              key={item.id}
              onClick={() => handleOpenItem(item)}
              className="group snap-start cursor-pointer min-w-[150px] lg:min-w-[160px]"
            >
              <div className="relative mb-3">
                <img
                  src={item.cover}
                  alt={item.title}
                  className={`w-full ${item.type === "Podcast" ? "aspect-square" : "aspect-[2/3]"} object-cover rounded-xl shadow-sm border border-[#E5E5EA] group-hover:shadow-lg group-hover:-translate-y-1 transition-all duration-300`}
                />
                <div className="absolute top-2 left-2 bg-white/95 backdrop-blur-sm text-[#1C1C1E] text-[9px] font-bold px-1.5 py-0.5 rounded flex items-center gap-1 shadow-sm uppercase tracking-wider">
                  {item.icon}
                  <span className="hidden sm:inline-block">{item.type}</span>
                </div>
                {/* Progress Bar with Monochrome Theme */}
                <div className="absolute bottom-0 left-0 w-full h-1.5 bg-white/60 rounded-b-xl overflow-hidden backdrop-blur-sm">
                  <div
                    className="h-full bg-[#1C1C1E]"
                    style={{ width: `${item.progress}%` }}
                  ></div>
                </div>
                <div className="absolute inset-0 bg-black/10 rounded-xl opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                  <div className="w-12 h-12 bg-white rounded-full shadow-lg flex items-center justify-center text-[#1C1C1E] group-hover:scale-110 transition-transform">
                    {item.type === "Reading" ||
                    item.type === "Sentence Study" ? (
                      <BookOpen size={20} />
                    ) : (
                      <Play size={20} className="ml-1" />
                    )}
                  </div>
                </div>
              </div>
              <h4 className="font-bold text-[#1C1C1E] line-clamp-1 text-sm transition-colors">
                {item.title}
              </h4>
              <p className="text-xs text-[#8E8E93] mt-0.5 truncate">
                {item.author}
              </p>
            </div>
          ))}
        </div>
      </div>

      <div className="mb-10">
        <h3 className="text-xl font-bold tracking-tight mb-6 text-[#1C1C1E]">
          Explore Collections
        </h3>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          {collections.map((collection) => (
            <div
              key={collection.id}
              onClick={() => handleOpenCollection(collection)}
              className="group bg-white rounded-[2rem] p-6 shadow-sm border border-[#E5E5EA] flex items-center justify-between cursor-pointer hover:shadow-md transition-all duration-300"
            >
              <div className="pr-4 flex-1">
                <h4 className="font-bold text-[#1C1C1E] text-lg mb-1 transition-colors">
                  {collection.title}
                </h4>
                <p className="text-sm text-[#8E8E93] line-clamp-2 leading-relaxed">
                  {collection.description}
                </p>
                <div className="mt-4 flex items-center gap-2 text-xs font-bold text-[#C7C7CC] uppercase tracking-wider">
                  <span>{collection.items.length} Items</span>
                  <ChevronRight
                    size={14}
                    className="text-[#8E8E93] group-hover:translate-x-1 transition-transform"
                  />
                </div>
              </div>

              <div className="flex -space-x-8 relative w-[100px] justify-end flex-shrink-0 mr-4">
                {collection.items
                  .slice(0, 3)
                  .reverse()
                  .map((item, idx) => (
                    <img
                      key={item.id}
                      src={item.cover}
                      alt="cover preview"
                      className="w-16 aspect-[2/3] object-cover rounded-lg shadow-sm border-[3px] border-white relative group-hover:-translate-y-2 transition-transform duration-300 bg-white"
                      style={{ zIndex: idx, transitionDelay: `${idx * 40}ms` }}
                    />
                  ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </main>
  );

  const renderCollectionDetail = () => {
    if (!activeData) return null;
    return (
      <main className="max-w-5xl mx-auto px-5 lg:px-10 pt-4 pb-12 animate-in fade-in slide-in-from-right-8 duration-300">
        <button
          onClick={handleBack}
          className="lg:hidden flex items-center gap-2 text-[#8E8E93] hover:text-[#1C1C1E] mb-6 font-semibold"
        >
          <ChevronLeft size={20} /> Back
        </button>

        <div className="mb-10 lg:mt-6">
          <h1 className="text-3xl lg:text-5xl font-bold tracking-tight text-[#1C1C1E] mb-3">
            {activeData.title}
          </h1>
          <p className="text-lg text-[#8E8E93] max-w-2xl">
            {activeData.description}
          </p>
          <div className="mt-4 inline-block bg-white px-3 py-1 rounded-full text-xs font-bold text-[#8E8E93] border border-[#E5E5EA]">
            {activeData.items.length} Items in Collection
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-y-8 gap-x-5">
          {activeData.items.map((item) => (
            <div
              key={item.id}
              onClick={() => handleOpenItem(item)}
              className="group cursor-pointer"
            >
              <div className="relative mb-3">
                <img
                  src={item.cover}
                  alt={item.title}
                  className={`w-full ${item.type === "Podcast" ? "aspect-square" : "aspect-[2/3]"} object-cover rounded-xl shadow-sm border border-[#E5E5EA] group-hover:shadow-lg group-hover:-translate-y-1 transition-all duration-300`}
                />
                <div className="absolute top-2 left-2 bg-white/95 backdrop-blur-sm text-[#1C1C1E] text-[9px] font-bold px-1.5 py-0.5 rounded flex items-center gap-1 shadow-sm uppercase tracking-wider">
                  {item.icon}
                  <span className="hidden sm:inline-block">{item.type}</span>
                </div>
                <div className="absolute inset-0 bg-black/10 rounded-xl opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                  <div className="w-10 h-10 bg-white rounded-full shadow-lg flex items-center justify-center text-[#1C1C1E] group-hover:scale-110 transition-transform">
                    {item.type === "Reading" ||
                    item.type === "Sentence Study" ? (
                      <BookOpen size={18} />
                    ) : (
                      <Play size={18} className="ml-1" />
                    )}
                  </div>
                </div>
              </div>
              <h4 className="font-bold text-[#1C1C1E] line-clamp-1 text-sm transition-colors">
                {item.title}
              </h4>
              <p className="text-xs text-[#8E8E93] mt-0.5 truncate">
                {item.author}
              </p>
            </div>
          ))}
        </div>
      </main>
    );
  };

  const renderItemDetail = () => {
    if (!activeData) return null;
    const isAudio =
      activeData.type === "Podcast" || activeData.type === "Audiobook";

    return (
      <main className="min-h-screen bg-white animate-in fade-in slide-in-from-right-8 duration-300 pb-20">
        <div className="relative w-full h-64 lg:h-80 overflow-hidden bg-[#1C1C1E] flex items-start p-6">
          <div
            className="absolute inset-0 opacity-30 bg-cover bg-center blur-2xl scale-110"
            style={{ backgroundImage: `url(${activeData.cover})` }}
          />
          <div className="absolute inset-0 bg-gradient-to-t from-white via-white/10 to-transparent" />

          <button
            onClick={handleBack}
            className="lg:hidden relative z-10 flex items-center justify-center w-10 h-10 bg-black/20 backdrop-blur-md rounded-full text-white hover:bg-black/40 transition-colors"
          >
            <ChevronLeft size={24} />
          </button>
        </div>

        <div className="max-w-4xl mx-auto px-6 lg:px-10 -mt-32 lg:-mt-40 relative z-10 flex flex-col md:flex-row gap-8 lg:gap-12">
          <div className="flex-shrink-0 mx-auto md:mx-0">
            <img
              src={activeData.cover}
              alt={activeData.title}
              className={`w-48 lg:w-64 ${isAudio ? "aspect-square rounded-2xl" : "aspect-[2/3] rounded-xl"} object-cover shadow-2xl border-4 border-white`}
            />
          </div>

          <div className="flex flex-col justify-end pt-4">
            <div className="inline-flex items-center gap-1.5 bg-[#F5F5F7] text-[#1C1C1E] border border-[#E5E5EA] text-xs font-bold uppercase tracking-wider px-2.5 py-1 rounded mb-3 w-fit">
              {activeData.icon} {activeData.type}
            </div>
            <h1 className="text-3xl lg:text-5xl font-bold tracking-tight text-[#1C1C1E] mb-2">
              {activeData.title}
            </h1>
            <p className="text-xl text-[#8E8E93] font-medium mb-8">
              {activeData.author}
            </p>

            {/* Action Buttons - Primary Action */}
            <div className="flex items-center gap-4 mb-10">
              <button className="flex-1 md:flex-none flex items-center justify-center gap-2 bg-[#1C1C1E] hover:bg-black text-white px-8 py-3.5 rounded-full font-bold text-lg transition-all hover:shadow-lg active:scale-95">
                {isAudio ? (
                  <Play fill="currentColor" size={20} />
                ) : (
                  <BookOpen fill="currentColor" size={20} />
                )}
                <span>{isAudio ? "Resume" : "Continue"}</span>
              </button>
              <button className="w-12 h-12 flex items-center justify-center rounded-full bg-[#F5F5F7] text-[#1C1C1E] hover:bg-[#E5E5EA] transition-colors border border-[#E5E5EA]">
                <Bookmark size={20} />
              </button>
              <button className="w-12 h-12 flex items-center justify-center rounded-full bg-[#F5F5F7] text-[#1C1C1E] hover:bg-[#E5E5EA] transition-colors border border-[#E5E5EA]">
                <Share2 size={20} />
              </button>
              <button className="w-12 h-12 flex items-center justify-center rounded-full bg-[#F5F5F7] text-[#1C1C1E] hover:bg-[#E5E5EA] transition-colors ml-auto md:ml-0 border border-[#E5E5EA]">
                <MoreHorizontal size={20} />
              </button>
            </div>

            {/* NEW: Learning Modes Section */}
            <div className="mb-10">
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-lg font-bold text-[#1C1C1E]">
                  Study Modes
                </h3>
                <span className="text-xs font-semibold text-[#8E8E93] uppercase tracking-wider bg-[#F5F5F7] px-2 py-1 rounded">
                  Select to start
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {isAudio ? (
                  <>
                    {/* Audio Modes */}
                    <div className="group flex items-start gap-4 p-4 rounded-2xl border border-[#E5E5EA] bg-white hover:border-[#1C1C1E] cursor-pointer transition-all duration-300 shadow-sm hover:shadow-md">
                      <div className="w-10 h-10 rounded-full bg-[#F5F5F7] group-hover:bg-[#1C1C1E] group-hover:text-white text-[#1C1C1E] flex items-center justify-center flex-shrink-0 transition-colors">
                        <Headphones size={20} />
                      </div>
                      <div>
                        <h4 className="font-bold text-[#1C1C1E] mb-1">
                          Casual Listening
                        </h4>
                        <p className="text-xs text-[#8E8E93] leading-relaxed">
                          Standard playback for immersion. Perfect for commutes
                          and background listening.
                        </p>
                      </div>
                    </div>
                    <div className="group flex items-start gap-4 p-4 rounded-2xl border border-[#E5E5EA] bg-[#F5F5F7] hover:bg-white hover:border-[#1C1C1E] cursor-pointer transition-all duration-300 shadow-sm hover:shadow-md">
                      <div className="w-10 h-10 rounded-full bg-white group-hover:bg-[#1C1C1E] group-hover:text-white text-[#1C1C1E] border border-[#E5E5EA] flex items-center justify-center flex-shrink-0 transition-colors">
                        <Subtitles size={20} />
                      </div>
                      <div>
                        <h4 className="font-bold text-[#1C1C1E] mb-1">
                          Interactive Transcript
                        </h4>
                        <p className="text-xs text-[#8E8E93] leading-relaxed">
                          Precision listening with synced subtitles. Tap any
                          word to pause and translate.
                        </p>
                      </div>
                    </div>
                  </>
                ) : (
                  <>
                    {/* Reading Modes */}
                    <div className="group flex items-start gap-4 p-4 rounded-2xl border border-[#E5E5EA] bg-white hover:border-[#1C1C1E] cursor-pointer transition-all duration-300 shadow-sm hover:shadow-md">
                      <div className="w-10 h-10 rounded-full bg-[#F5F5F7] group-hover:bg-[#1C1C1E] group-hover:text-white text-[#1C1C1E] flex items-center justify-center flex-shrink-0 transition-colors">
                        <TextSelect size={20} />
                      </div>
                      <div>
                        <h4 className="font-bold text-[#1C1C1E] mb-1">
                          Immersive Reading
                        </h4>
                        <p className="text-xs text-[#8E8E93] leading-relaxed">
                          Continuous reading experience with AI-powered word
                          lookup and context explanations.
                        </p>
                      </div>
                    </div>
                    <div className="group flex items-start gap-4 p-4 rounded-2xl border border-[#E5E5EA] bg-[#F5F5F7] hover:bg-white hover:border-[#1C1C1E] cursor-pointer transition-all duration-300 shadow-sm hover:shadow-md">
                      <div className="w-10 h-10 rounded-full bg-white group-hover:bg-[#1C1C1E] group-hover:text-white text-[#1C1C1E] border border-[#E5E5EA] flex items-center justify-center flex-shrink-0 transition-colors">
                        <Target size={20} />
                      </div>
                      <div>
                        <h4 className="font-bold text-[#1C1C1E] mb-1">
                          Sentence Mastery
                        </h4>
                        <p className="text-xs text-[#8E8E93] leading-relaxed">
                          Progressive i+1 learning. Break down complex sentences
                          piece by piece.
                        </p>
                      </div>
                    </div>
                  </>
                )}
              </div>
            </div>

            {/* About Section */}
            <div>
              <h3 className="text-lg font-bold mb-2 text-[#1C1C1E]">
                About this {activeData.type.toLowerCase()}
              </h3>
              <p className="text-[#8E8E93] leading-relaxed text-lg">
                {activeData.description ||
                  "Dive into this amazing content and improve your English skills with context-aware learning and intelligent spaced repetition."}
              </p>
            </div>
          </div>
        </div>
      </main>
    );
  };

  return (
    <div
      className={`min-h-screen text-[#1C1C1E] font-sans ${currentView === "item" ? "bg-white" : "bg-[#F5F5F7]"} pb-28 lg:pb-0`}
    >
      {renderTopNav(currentView !== "home")}

      {currentView === "home" && renderHome()}
      {currentView === "collection" && renderCollectionDetail()}
      {currentView === "item" && renderItemDetail()}

      {/* --- Mobile Floating Action Button (Voice Lab) --- */}
      {currentView === "home" && (
        <div className="lg:hidden fixed bottom-24 right-6 z-50">
          <button className="bg-[#1C1C1E] text-white w-14 h-14 rounded-full shadow-lg shadow-gray-400 flex items-center justify-center hover:bg-black transition-colors hover:scale-105 active:scale-95">
            <Mic size={24} />
          </button>
        </div>
      )}

      {/* --- Mobile Bottom Navigation (Monochrome Theme) --- */}
      {currentView === "home" && (
        <nav className="lg:hidden fixed bottom-0 w-full bg-[#1C1C1E] backdrop-blur-lg px-6 py-3 flex justify-between items-center z-50 pb-safe shadow-[0_-4px_20px_rgba(0,0,0,0.1)]">
          {[
            { id: "home", icon: <Home size={22} />, label: "Home" },
            { id: "library", icon: <BookOpen size={22} />, label: "Library" },
            { id: "discover", icon: <Compass size={22} />, label: "Discover" },
            { id: "stats", icon: <BarChart2 size={22} />, label: "Stats" },
            { id: "settings", icon: <Settings size={22} />, label: "Settings" },
          ].map((item) => (
            <button
              key={item.id}
              onClick={() => setActiveTab(item.id)}
              className={`flex flex-col items-center gap-1 transition-colors ${
                activeTab === item.id
                  ? "text-white"
                  : "text-[#8E8E93] hover:text-[#C7C7CC]"
              }`}
            >
              {item.icon}
              <span className="text-[10px] font-semibold">{item.label}</span>
            </button>
          ))}
        </nav>
      )}

      <style
        dangerouslySetInnerHTML={{
          __html: `
        .hide-scrollbar::-webkit-scrollbar {
          display: none;
        }
        .hide-scrollbar {
          -ms-overflow-style: none;
          scrollbar-width: none;
        }
        .pb-safe {
          padding-bottom: env(safe-area-inset-bottom, 16px);
        }
      `,
        }}
      />
    </div>
  );
};

export default App;
