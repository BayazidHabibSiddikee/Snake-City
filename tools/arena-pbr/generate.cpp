// Original tileable physically based map generator. Offline only; no paid
// services, copied imagery, or native runtime dependencies.
#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <string>
#include <vector>
constexpr int N=256;
constexpr double TAU=6.283185307179586;
static double clamp(double v,double lo=0,double hi=1){return std::clamp(v,lo,hi);}
static int wrap(int i,int p){return (i%p+p)%p;}
static double hash(int x,int y,unsigned seed){
  uint32_t h=uint32_t(x)*0x9e3779b1u ^ uint32_t(y)*0x85ebca77u ^ seed;
  h^=h>>16;h*=0x7feb352du;h^=h>>15;h*=0x846ca68bu;h^=h>>16;
  return double(h)/4294967295.0;
}
static double noise(double x,double y,int period,unsigned seed){
  const int ix=int(std::floor(x)),iy=int(std::floor(y));
  double fx=x-ix,fy=y-iy;fx=fx*fx*(3-2*fx);fy=fy*fy*(3-2*fy);
  auto h=[&](int a,int b){return hash(wrap(a,period),wrap(b,period),seed);};
  return std::lerp(std::lerp(h(ix,iy),h(ix+1,iy),fx),std::lerp(h(ix,iy+1),h(ix+1,iy+1),fx),fy);
}
static double fbm(double u,double v,unsigned seed){
  return noise(u*8,v*8,8,seed)*.46+noise(u*16,v*16,16,seed+1)*.27+
  noise(u*32,v*32,32,seed+2)*.17+noise(u*64,v*64,64,seed+3)*.10;
}
// Distances to two nearest periodic Voronoi sites, producing tileable crevices.
static double crack(double u,double v,int period,unsigned seed){
  double x=u*period,y=v*period;int ix=int(std::floor(x)),iy=int(std::floor(y));
  double a=1e9,b=1e9;
  for(int dy=-1;dy<=1;dy++)for(int dx=-1;dx<=1;dx++){
    int cx=ix+dx,cy=iy+dy;double px=cx+.15+.7*hash(wrap(cx,period),wrap(cy,period),seed);
    double py=cy+.15+.7*hash(wrap(cx,period),wrap(cy,period),seed+13);
    double d=std::hypot(x-px,y-py);if(d<a){b=a;a=d;}else if(d<b)b=d;
  }
  return clamp((b-a)*9.5);
}
using Pixel=std::array<unsigned char,3>;
static unsigned char byte(double v){return static_cast<unsigned char>(std::round(clamp(v)*255));}
static void ppm(const std::filesystem::path& path,const std::vector<Pixel>& pixels){
  std::ofstream out(path,std::ios::binary);out<<"P6\n"<<N<<" "<<N<<"\n255\n";
  for(const auto& px:pixels)out.write(reinterpret_cast<const char*>(px.data()),3);
  if(!out)throw std::runtime_error("write failed: "+path.string());
}
struct Surface {std::string name;unsigned seed;int style;double roughness,metalness,normalStrength;};
static void generate(const std::filesystem::path& root,const Surface& s){
  std::vector<double> height(N*N),color(N*N),rough(N*N),ao(N*N);
  for(int y=0;y<N;y++)for(int x=0;x<N;x++){
    const int i=y*N+x;double u=double(x)/N,v=double(y)/N;
    const double n=fbm(u,v,s.seed), detail=noise(u*96,v*96,96,s.seed+20);
    const double warp=.025*(noise(u*8,v*8,8,s.seed+33)-.5);
    double relief=crack(u+warp,v-warp,s.style==1?6:s.style==2?9:7,s.seed+8);
    double grain=.22*detail+.46*n+.32*relief;
    if(s.style==0)grain=.55*n+.30*relief+.15*detail;
    if(s.style==1)grain=.55*relief+.35*n+.1*detail; // fractured obsidian
    if(s.style==2){const double layers=.5+.5*std::sin(TAU*(u*3+v*7)+n*3);grain=.45*relief+.38*n+.17*layers;} // ice strata
    if(s.style==3){
      // Offset, worn stone paving. Integer periods keep the tile seamless.
      double yy=v*6, xx=u*4+.5*(int(std::floor(yy))%2);
      double joint=std::min(std::min(xx-std::floor(xx),1-(xx-std::floor(xx))), std::min(yy-std::floor(yy),1-(yy-std::floor(yy))));
      relief=clamp((joint+.035*(n-.5))*18);
      grain=.62*relief+.27*n+.11*detail;
    }
    height[i]=grain;
    // Neutral albedo: map palettes supply color rather than multiplying two dark textures.
    color[i]=clamp(.62+.28*n+.10*relief-.09*(1-relief),.50,.99);
    rough[i]=clamp(s.roughness+.22*(n-.5)+.13*(1-relief),.15,.98);
    ao[i]=clamp(.79+.21*relief,.72,1);
  }
  std::vector<Pixel> albedo(N*N),normal(N*N),orm(N*N);
  auto sample=[&](int x,int y){return height[wrap(y,N)*N+wrap(x,N)];};
  for(int y=0;y<N;y++)for(int x=0;x<N;x++){
    int i=y*N+x;const auto c=byte(color[i]);albedo[i]={c,c,c};
    double nx=-(sample(x+1,y)-sample(x-1,y))*s.normalStrength;
    double ny=(sample(x,y+1)-sample(x,y-1))*s.normalStrength; // OpenGL +Y
    double len=std::sqrt(nx*nx+ny*ny+1);
    normal[i]={byte(nx/len*.5+.5),byte(ny/len*.5+.5),byte(1/len*.5+.5)};
    orm[i]={byte(ao[i]),byte(rough[i]),byte(s.metalness)};
  }
  ppm(root/(s.name+"-albedo.ppm"),albedo);
  ppm(root/(s.name+"-normal.ppm"),normal);
  ppm(root/(s.name+"-orm.ppm"),orm);
}
int main(int argc,char** argv){
  if(argc!=2){std::cerr<<"usage: arena-pbr <output directory>\n";return 2;}
  std::filesystem::path out=argv[1];std::filesystem::create_directories(out);
  for(const auto& s:std::array<Surface,5>{{
    {"crimson_graveyard",77123,0,.87,0,2.2},
    {"soul_foundry",33911,1,.48,.035,2.7},
    {"frost_grave_ridge",52133,2,.34,0,1.85},
    {"bloodstone_ruins",94129,3,.78,0,2.3},
    {"weathered_stone",12559,0,.76,0,2.8}
  }})generate(out,s);
  std::cout<<"Generated five original 256x256 tileable PBR surface packs.\n";
}
