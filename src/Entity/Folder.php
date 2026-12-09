<?php

namespace Golpilolz\MediaLibrary\Entity;

use Doctrine\Common\Collections\ArrayCollection;
use Doctrine\Common\Collections\Collection;
use Doctrine\ORM\Mapping as ORM;
use Golpilolz\MediaLibrary\Repository\FolderRepository;

#[ORM\Entity(repositoryClass: FolderRepository::class)]
class Folder
{
    #[ORM\Id]
    #[ORM\GeneratedValue]
    #[ORM\Column]
    protected int $id;

    /** @var Collection<int, File> */
    #[ORM\OneToMany(mappedBy: "folder", targetEntity: File::class)]
    protected Collection $files;

    #[ORM\ManyToOne(targetEntity: Folder::class, inversedBy: "children")]
    #[ORM\JoinColumn(name: "parent_id", referencedColumnName: "id", nullable: true)]
    protected ?Folder $parent = null;

    /** @var Collection<int, Folder> */
    #[ORM\OneToMany(mappedBy: "parent", targetEntity: Folder::class)]
    protected Collection $children;

    #[ORM\Column(name: "name", type: "string", length: 255)]
    protected string $name;

    public function __construct()
    {
        $this->files = new ArrayCollection();
        $this->children = new ArrayCollection();
    }

    public function getId(): int
    {
        return $this->id;
    }

    public function getName(): string
    {
        return $this->name;
    }

    public function setName(string $name): static
    {
        $this->name = $name;
        return $this;
    }

    /** @return Collection<int, File> */
    public function getFiles(): Collection
    {
        return $this->files;
    }

    /**
     * Null for a root folder.
     */
    public function getParent(): ?Folder
    {
        return $this->parent;
    }

    public function setParent(?Folder $parent): static
    {
        $this->parent = $parent;
        return $this;
    }
}
